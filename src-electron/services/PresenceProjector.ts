/**
 * Presence 快照投影器：把「两个引擎的原始输出」投影成对外的 PresenceSnapshot。
 *
 * 从 Presence.ts 抽出的职责（原 :650-819）：
 *   1. legacy / shadow / pure 三模式的选择与切换重置；
 *   2. 纯引擎（domain/presence-engine）的旁路状态托管与转移形状换算；
 *   3. 快照投影（legacy 用 tracker.snapshot，pure 用 pureState）。
 *
 * 为什么必须单独一层：纯引擎刻意不持有墙钟、不持有 IO（见 presence-engine.ts 头部约束），
 * 「lastSeenAt / lastChangedAt / 最后已知 match」这些墙钟字段只能在接线层补齐。
 * 把这些适配集中在一个类里，才能保证 pure 模式的快照字段与 legacy 同形同语义。
 */
import type {
  AppSettings,
  PresenceEngineMode,
  PresenceMatch,
  PresenceSnapshot,
  PresenceState,
  WatchedPresence,
  WatchPlayer
} from '@shared/contracts'
import { toServerKey } from '../collector/snapshot-source'
import { EMPTY_STATE, reducePresence } from '../domain/presence-engine'
import type {
  Observation as PureObservation,
  PresenceState as PurePresenceState,
  PresenceTransition as PurePresenceTransition,
  SnapshotMeta
} from '../domain/presence-engine'
import { LogicalClock } from '../kernel/clock'
import { Logger } from '../utils/logger'
import {
  diffTransitions,
  toIdentityId,
  toPlayerId,
  type PresenceObservation,
  type PresenceTransition,
  type SnapshotCoverage
} from './presence-core'

/** 投影输入：本轮观测 + legacy 引擎（tracker）的产出 + 覆盖范围。 */
export interface ProjectionInput {
  observations: PresenceObservation[]
  /** legacy tracker 本轮的转移。pure 模式只用于对比，shadow 模式只用于告警。 */
  legacyTransitions: PresenceTransition[]
  /** legacy tracker 本轮的快照。pure 模式会被替换，但字段形状以它为准。 */
  legacySnapshot: PresenceSnapshot
  coverage: SnapshotCoverage
  missThreshold: number
  now: Date
}

/** 投影输出：最终转移 + 最终快照。 */
export interface ProjectionOutput {
  transitions: PresenceTransition[]
  snapshot: PresenceSnapshot
}

export class PresenceProjector {
  private readonly logger = new Logger('PresenceProjector')
  /** 纯引擎的旁路状态：与 tracker 完全隔离，只有引擎模式允许时才被读取。 */
  private pureState: PurePresenceState = EMPTY_STATE
  private pureClock = new LogicalClock()
  /** 纯引擎视角的墙钟字段：引擎本身不持有时间，时间戳由投影器在每轮补齐。 */
  private readonly pureLastSeenAt = new Map<string, string>()
  private readonly pureLastChangedAt = new Map<string, string>()
  private readonly pureLastMatchByIdentity = new Map<string, PresenceMatch>()
  /** 上一轮使用的引擎模式；null 表示还没跑过。用于在模式切换时重置纯引擎。 */
  private engineMode: PresenceEngineMode | null = null

  /** 当前引擎模式（诊断用）；未跑过时为 null。 */
  get mode(): PresenceEngineMode | null {
    return this.engineMode
  }

  /**
   * 读取当前引擎模式，并在模式切换时重置纯引擎。
   *
   * 为什么切换要重置：shadow 观察期跑出来的 pureState 只用于对比，一旦切到 pure，
   * 拿它直接驱动输出会把「期间累积的 missCount」当成真实历史，产生迁移瞬间的假离线。
   * 重置后第一轮 pure 只建立基线（与启动首帧一致：不产出转移），行为可解释。
   * PresenceTracker 不重置 —— 它是 legacy 的回滚底本，任何时候都必须连续。
   */
  resolveEngineMode(settings: AppSettings): PresenceEngineMode {
    const mode: PresenceEngineMode = settings.presenceEngine ?? 'legacy'
    if (this.engineMode !== mode) {
      this.engineMode = mode
      // legacy 模式下纯引擎完全不跑，重置后保持 EMPTY_STATE；切到 shadow/pure 时也必须先清空，
      // 否则上一轮观察期的状态会被当作本轮基线。
      this.resetPureEngine()
    }
    return mode
  }

  /**
   * 跑一轮投影：按模式决定「用谁的状态驱动输出」。
   *
   * - legacy：原样返回 tracker 的转移与快照（纯引擎一次都不跑，零开销、零行为变化）；
   * - shadow：纯引擎跑但只做对比，输出完全来自 tracker；
   * - pure：纯引擎的状态与转移接管输出。
   */
  project(input: ProjectionInput): ProjectionOutput {
    const mode = this.engineMode ?? 'legacy'
    const pureRun = this.runPureEngine(
      mode,
      input.observations,
      input.legacyTransitions,
      input.coverage,
      input.missThreshold,
      input.now
    )
    // shadow 模式只用纯引擎做对比，绝不接管输出；只有 pure 模式才让纯引擎驱动 DB / 通知。
    const transitions = mode === 'pure' && pureRun ? pureRun.transitions : input.legacyTransitions
    const snapshot =
      mode === 'pure'
        ? this.pureSnapshot(input.legacySnapshot, input.coverage, input.now)
        : input.legacySnapshot
    return { transitions, snapshot }
  }

  /** 只读诊断：纯引擎对某玩家的当前判定。 */
  purePhaseOf(playerId: number): PresenceState {
    return this.pureState.items.get(toIdentityId(playerId))?.phase ?? 'unknown'
  }

  /** 只读诊断：纯引擎当前版本号。 */
  get pureVersion(): number {
    return this.pureState.version
  }

  private resetPureEngine(): void {
    this.pureState = EMPTY_STATE
    // clock 从 1 重新起算：EMPTY_STATE.version = 0 是哨兵，不重置会让版本号跨模式延续。
    this.pureClock = new LogicalClock()
    this.pureLastSeenAt.clear()
    this.pureLastChangedAt.clear()
    this.pureLastMatchByIdentity.clear()
  }

  /**
   * 跑一次纯引擎，返回换算回 legacy 形状的转移列表。
   *
   * legacy 模式直接返回 null 且不做任何事 —— 这是「默认配置行为零变化」的硬保证：
   * 没有 reducePresence 调用、没有 clock 推进、没有日志。
   */
  private runPureEngine(
    mode: PresenceEngineMode,
    observations: PresenceObservation[],
    legacyTransitions: PresenceTransition[],
    coverage: SnapshotCoverage,
    missThreshold: number,
    now: Date
  ): { transitions: PresenceTransition[] } | null {
    if (mode === 'legacy') {
      return null
    }

    const pureObservations = observations.map((observation) => {
      return {
        identityId: toIdentityId(observation.playerId),
        name: observation.name,
        clan: observation.clan,
        serverKey: observation.matches[0] ? toServerKey(observation.matches[0].serverAddress) : null
      } satisfies PureObservation
    })

    const converted = new Map<number, PresenceMatch>()
    for (const observation of observations) {
      const match = observation.matches[0]
      if (match) {
        converted.set(observation.playerId, match)
      }
    }

    const meta: SnapshotMeta = {
      version: this.pureClock.now(),
      complete: coverage.complete,
      ...(coverage.servers === undefined ? {} : { coveredKeys: coverage.servers })
    }

    // missThreshold 沿用 legacy 的自适应值（missThresholdFor(interval)）：
    // 接线期必须让两个引擎在同一阈值下比较，否则差异全部来自阈值而非逻辑。
    const previousState = this.pureState
    const pureResult = reducePresence(previousState, pureObservations, meta, missThreshold)
    this.pureState = pureResult.state

    // 纯引擎不持有墙钟：lastSeenAt / lastMatch / lastChangedAt 由投影器按本轮观测补齐，
    // 保证 pure 模式的快照字段与 legacy 同形同语义（legacy 首次观测即写 lastChangedAt）。
    //
    // 顺序很关键：先把「上一轮的 match」快照下来，**再**写入本轮观测。
    // legacy 的 previous 字段取的是更新前的 matches[0]，早写一步就会把它变成新 match，
    // server-change 的「从哪来」信息就被抹掉了。
    const stamp = now.toISOString()
    for (const observation of pureObservations) {
      if (observation.serverKey === null) {
        continue
      }
      this.pureLastSeenAt.set(observation.identityId, stamp)
      if (!previousState.items.has(observation.identityId)) {
        this.pureLastChangedAt.set(observation.identityId, stamp)
      }
    }

    const previousMatches = new Map(this.pureLastMatchByIdentity)
    for (const observation of observations) {
      const match = converted.get(observation.playerId)
      if (match) {
        this.pureLastMatchByIdentity.set(toIdentityId(observation.playerId), match)
      }
    }

    const pureTransitions = pureResult.transitions.map((transition) =>
      this.toLegacyTransition(transition, converted, previousMatches, stamp)
    )

    const diffs = diffTransitions(legacyTransitions, pureResult.transitions)
    if (diffs.length > 0) {
      this.logger.warn('presence 双引擎不一致', {
        mode,
        count: diffs.length,
        sample: diffs.slice(0, 5)
      })
    }

    return { transitions: pureTransitions }
  }

  /**
   * 把纯引擎转移换算成 legacy 形状，使 recordTransition / snapshot 无需分叉。
   *
   * `match` 的三条规则不是随手写的，而是逐条对齐 PresenceTracker.apply：
   *
   * | 转移 | legacy 的 match | 为什么 |
   * | --- | --- | --- |
   * | online / server-change | 本轮命中的 match | 记录「去了哪」 |
   * | offline（missing 达阈值） | **最后已知** match | recordTransition 靠它写 server_address，否则离线历史丢服务器 |
   * | offline（unknown 收敛） | null | legacy 的 convergeUnknownToOffline 明确传 null |
   * | unknown | 最后已知 match | legacy 也传 previousMatch |
   *
   * 纯引擎只给 serverKey（规范化主机键），不带完整 match，所以这份「最后已知」由投影器记住。
   * 这是接线层必须存在的适配，改引擎本体不是解法。
   */
  private toLegacyTransition(
    transition: PurePresenceTransition,
    converted: Map<number, PresenceMatch>,
    previousMatches: Map<string, PresenceMatch>,
    stamp: string
  ): PresenceTransition {
    const playerId = toPlayerId(transition.identityId)
    // previous 必须取「本轮观测写入之前」的值，与 legacy 的 previousMatch 逐字对齐。
    const previous = previousMatches.get(transition.identityId) ?? null
    const current = playerId === null ? null : converted.get(playerId) ?? null

    let match: PresenceMatch | null
    if (transition.type === 'online' || transition.type === 'server-change') {
      match = current ?? previous
    } else if (transition.type === 'offline') {
      // unknown → offline 的收敛路径 legacy 传 null，其余离线沿用最后已知 match。
      match = transition.fromPhase === 'unknown' ? null : previous
    } else {
      match = previous
    }

    this.pureLastChangedAt.set(transition.identityId, stamp)

    return {
      playerId: playerId ?? -1,
      identityId: transition.identityId,
      name: transition.name,
      type: transition.type,
      match,
      previous,
      // 与 legacy 对齐：unknown 是「这一轮没看清」，从不发通知。
      notify: transition.type !== 'unknown',
      changedAt: stamp
    }
  }

  /**
   * 纯引擎驱动的快照。字段与 tracker.snapshot 完全一致，只是状态来源换成 pureState。
   *
   * watched 列表直接取 legacy 快照的 watched（同一份关注列表，顺序与 playerId 一致），
   * 这样投影器不必再依赖 WatchlistService。
   */
  private pureSnapshot(
    legacySnapshot: PresenceSnapshot,
    coverage: SnapshotCoverage,
    now: Date
  ): PresenceSnapshot {
    const entries: WatchedPresence[] = legacySnapshot.watched.map((player) => {
      const identityId = toIdentityId(player.playerId)
      const item = this.pureState.items.get(identityId)
      const match = this.pureLastMatchByIdentity.get(identityId) ?? null
      return {
        playerId: player.playerId,
        name: player.name,
        clan: player.clan,
        state: item ? toContractState(item.phase) : 'unknown',
        matches: item && item.phase === 'online' && match ? [match] : [],
        lastSeenAt: this.pureLastSeenAt.get(identityId) ?? null,
        lastChangedAt: this.pureLastChangedAt.get(identityId) ?? null
      }
    })

    return {
      watched: entries,
      self: null,
      selfServer: null,
      updatedAt: now.toISOString(),
      source: legacySnapshot.source,
      complete: coverage.complete
    }
  }
}

/** 纯引擎三态 → 契约层三态。注意 pure 引擎叫 phase（避开与 PresenceState 类型名冲突）。 */
function toContractState(phase: 'online' | 'unknown' | 'offline'): PresenceState {
  return phase
}

/** 兼容导出：旧调用方可能从 Presence.ts 拿到 watchPlayer 形状，这里不做额外约束。 */
export type { WatchPlayer }
