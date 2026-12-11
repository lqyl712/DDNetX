/**
 * legacy 在线状态机（PresenceTracker）。
 *
 * 从 Presence.ts 抽出，行为逐字保持不变——它是 pure 引擎的「回滚底本」：
 * 无论 presenceEngine 开关怎么切，这个 tracker 的内部状态都必须保持连续，
 * 随时切回 legacy 都不能丢状态（见 presence-wiring.test.ts 的三模式切换用例）。
 *
 * 唯一的行为修正：`resolveMissing` 的覆盖范围比较改为**规范化后**比较
 * （toServerKey 口径），因为 coverage.servers 来自 ServerQueryResult.coveredKeys
 * （host:port 小写键），而 previousMatch.serverAddress 来自 servers.json 的原始地址。
 * 两者绝大多数时候逐字相同，但大小写/端口前导零不同就会漏判覆盖 → 误判离线。
 */
import type { PresenceMatch, PresenceSnapshot, PresenceState, WatchedPresence, WatchPlayer } from '@shared/contracts'
import { toServerKey } from '../collector/snapshot-source'
import {
  DEFAULT_MISS_THRESHOLD,
  FULL_SNAPSHOT,
  missThresholdFor,
  type PresenceObservation,
  type PresenceTransition,
  type SnapshotCoverage
} from './presence-core'

export { missThresholdFor }

interface TrackerState {
  initialized: boolean
  state: PresenceState
  name: string
  misses: number
  matches: PresenceMatch[]
  lastSeenAt: string | null
  lastChangedAt: string | null
  /**
   * 最后一次确认在线时的 match，**永不清空**（与 matches 不同）。
   *
   * 为什么需要单独一份：转 unknown 时 matches 会被清空（unknown 的语义就是「这一帧
   * 没看清」，不该继续展示旧的服务器信息）。但 unknown → offline 的收敛必须知道
   * 「他上次在哪台服」，否则无法判断那台服这一帧到底有没有被覆盖 ——
   * 没有这个信息就只能二选一：要么误判离线，要么永远卡在 unknown。
   */
  lastKnown: PresenceMatch | null
}

export class PresenceTracker {
  private readonly states = new Map<number, TrackerState>()

  apply(
    observations: PresenceObservation[],
    now = new Date(),
    missThreshold = DEFAULT_MISS_THRESHOLD,
    coverage: SnapshotCoverage = FULL_SNAPSHOT
  ): PresenceTransition[] {
    const transitions: PresenceTransition[] = []
    const seen = new Set<number>()
    const threshold = Math.max(1, Math.trunc(missThreshold))

    for (const observation of observations) {
      seen.add(observation.playerId)
      const current =
        this.states.get(observation.playerId) ??
        ({
          initialized: false,
          state: 'unknown',
          name: '',
          misses: 0,
          matches: [],
          lastSeenAt: null,
          lastChangedAt: null,
          lastKnown: null
        } satisfies TrackerState)
      current.name = observation.name
      const previousMatch = current.matches[0] ?? null
      const nextMatch = observation.matches[0] ?? null

      if (nextMatch) {
        current.misses = 0
        current.lastSeenAt = now.toISOString()
        // 只有真的看到才更新「最后已知」：unknown/offline 不能把它抹掉。
        current.lastKnown = nextMatch

        if (!current.initialized) {
          current.state = 'online'
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          current.initialized = true
        } else if (current.state !== 'online') {
          current.state = 'online'
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          transitions.push({
            playerId: observation.playerId,
            name: observation.name,
            type: 'online',
            match: nextMatch,
            previous: previousMatch,
            notify: true,
            changedAt: current.lastChangedAt
          })
        } else if (serverAddressSetChanged(previousMatch, nextMatch)) {
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          transitions.push({
            playerId: observation.playerId,
            name: observation.name,
            type: 'server-change',
            match: nextMatch,
            previous: previousMatch,
            notify: true,
            changedAt: current.lastChangedAt
          })
        } else {
          current.matches = observation.matches
        }
      } else {
        if (!current.initialized) {
          current.initialized = true
          current.misses = 0
          current.state = 'unknown'
        } else if (current.state === 'online') {
          current.misses += 1
          if (current.misses >= threshold) {
            const presence = this.resolveMissing(previousMatch, coverage)
            current.state = presence.state
            current.lastChangedAt = now.toISOString()
            transitions.push({
              playerId: observation.playerId,
              name: observation.name,
              type: presence.transition,
              match: previousMatch,
              previous: previousMatch,
              // 只有真正判定离线才发通知；unknown 是「看不全」而非事实变化。
              notify: presence.transition === 'offline',
              changedAt: current.lastChangedAt
            })
            current.matches = []
          }
        } else if (current.state === 'unknown' && current.lastSeenAt) {
          this.convergeUnknownToOffline(current, coverage, now, transitions, {
            playerId: observation.playerId,
            name: observation.name
          })
        }
      }

      this.states.set(observation.playerId, current)
    }

    for (const [playerId, state] of this.states) {
      if (seen.has(playerId)) {
        continue
      }
      if (state.state === 'online') {
        state.misses += 1
        if (state.misses >= threshold) {
          const previousMatch = state.matches[0] ?? null
          const presence = this.resolveMissing(previousMatch, coverage)
          state.state = presence.state
          state.lastChangedAt = now.toISOString()
          if (state.name) {
            transitions.push({
              playerId,
              name: state.name,
              type: presence.transition,
              match: previousMatch,
              previous: previousMatch,
              notify: presence.transition === 'offline',
              changedAt: state.lastChangedAt
            })
          }
          state.matches = []
        }
      } else if (state.state === 'unknown' && state.lastSeenAt) {
        this.convergeUnknownToOffline(state, coverage, now, transitions, {
          playerId,
          name: state.name
        })
      }
    }

    return transitions
  }

  /**
   * 投影快照。
   *
   * `complete` 必须由调用方从 PresenceService 透传（它已把「分页完整」与
   * 「数据源确实报过 clients」合成一个布尔值），前端要靠它区分
   * 「这一帧确实没人」与「这一帧没看全」。
   *
   * 这里的默认参数 `true` 只是为了让既有调用点少写一个实参，**不是**
   * 「缺字段按 true 兜底」的口径：契约层（PresenceSnapshot.complete）现在要求
   * 缓存里的 complete 必须是 boolean，缺字段的旧快照会被 isPresenceSnapshot
   * 直接丢弃。别把这个默认值当成可以省掉覆盖度判定的理由。
   */
  snapshot(
    watched: WatchPlayer[],
    source: PresenceSnapshot['source'],
    now = new Date(),
    complete = true
  ): PresenceSnapshot {
    const entries: WatchedPresence[] = watched.map((player) => {
      const state = this.states.get(player.id)
      return {
        playerId: player.id,
        name: player.name,
        clan: player.clan,
        state: state?.state ?? 'unknown',
        matches: state?.matches ?? [],
        lastSeenAt: state?.lastSeenAt ?? null,
        lastChangedAt: state?.lastChangedAt ?? null
      }
    })

    return {
      watched: entries,
      self: null,
      selfServer: null,
      updatedAt: now.toISOString(),
      source,
      complete
    }
  }

  /**
   * unknown → offline 收敛：只有拿到「可信的覆盖」时才能把「未知」升级为「确认离线」，
   * 否则玩家会永远卡在 unknown（分片模式下可能一直看不到那台服务器）。
   * 这条路径不再发通知（unknown 阶段已经压过一次），只补历史与会话收尾。
   *
   * 「可信的覆盖」有两种形态，缺一不可判：
   *   - coverage.servers 给了且确实覆盖了该玩家上次所在服务器（看过且不在）；
   *   - 没有 servers 但 complete=true（全量快照）。
   * 只有 complete=true 而覆盖集合明确**不含**那台服时，仍然必须保持 unknown。
   */
  private convergeUnknownToOffline(
    state: TrackerState,
    coverage: SnapshotCoverage,
    now: Date,
    transitions: PresenceTransition[],
    identity: { playerId: number; name: string }
  ): void {
    const covered = coverage.servers
    // 用 lastKnown 而不是 matches：转 unknown 时 matches 已被清空，
    // 那里读不到「他上次在哪台服」，覆盖判定就无从谈起。
    const address = state.lastKnown?.serverAddress
    if (covered && covered.size > 0) {
      if (!address || !isCoveredAddress(covered, address)) {
        return
      }
    } else if (!coverage.complete) {
      return
    }
    state.state = 'offline'
    state.lastChangedAt = now.toISOString()
    if (state.name) {
      transitions.push({
        playerId: identity.playerId,
        name: identity.name || state.name,
        type: 'offline',
        match: null,
        previous: null,
        notify: false,
        changedAt: state.lastChangedAt
      })
    }
  }

  /**
   * 缺失时该判 offline 还是 unknown。
   *
   * 判定规则（与 presence-engine 的设计表逐行一致）：
   *   - 覆盖范围未知（既没有 complete，也没有 servers）→ 一律 unknown（最保守）；
   *   - 给了 servers 且玩家上次所在服务器**不在其中** → unknown：
   *     这一帧根本没看那台服，「没看到」不构成任何证据；
   *   - 给了 servers 且**确实覆盖了**那台服 → 看过了，人不在上面 → offline
   *     （这正是分片模式能安全判离线的唯一情形）；
   *   - 没有 servers 但 complete=true → 全量快照，没看到就是真的不在 → offline。
   *
   * 为什么 complete=true 时也要看 servers：complete 是「这个列表取全了」，
   * 不是「这些服务器都看过了」——分页完整**不等于**覆盖完整。
   * 覆盖集合一旦给出，它比 complete 更有话语权。
   *
   * 实测注记（2026-12-11）：当前 master 的 servers.json 里 1433 台全都带
   * info.clients（290 台非空、1143 台空数组，无一缺字段），空数组是「明确没人」，
   * 因此线上覆盖集合等于全集、本分支不触发。它防的是分页/过滤/镜像等
   * 「只回了一部分服务器」的场景。
   */
  private resolveMissing(
    previousMatch: PresenceMatch | null,
    coverage: SnapshotCoverage
  ): { state: PresenceState; transition: 'offline' | 'unknown' } {
    const covered = coverage.servers
    const address = previousMatch?.serverAddress
    if (covered && covered.size > 0) {
      // 覆盖集合给定时，它就是「这一帧看过哪些服务器」的唯一事实来源。
      return address && isCoveredAddress(covered, address)
        ? { state: 'offline', transition: 'offline' }
        : { state: 'unknown', transition: 'unknown' }
    }
    if (!coverage.complete) {
      return { state: 'unknown', transition: 'unknown' }
    }
    return { state: 'offline', transition: 'offline' }
  }

  reset(): void {
    this.states.clear()
  }

  /**
   * 忘记单个玩家的状态（关注被移除时调用）。
   *
   * 为什么不能直接 reset()：reset 会清掉**所有**玩家的状态，包括那些仍在关注的人；
   * 下一轮它们会被当成「首次观测」重新建立基线，期间不产生任何转移 ——
   * 一次删除操作就让全站状态机失忆，代价太大。
   *
   * 为什么必须忘：watch_players 行删除后 player_sessions 级联删除，但 tracker 里
   * 还留着该 playerId 的状态，下一轮仍会为它产出 offline 转移 → history.record
   * 用已删除的 player_id 插 presence_events → 外键约束失败 → 整轮刷新抛异常。
   *
   * 返回是否真的存在过该状态（便于测试与诊断）。
   */
  forget(playerId: number): boolean {
    return this.states.delete(playerId)
  }

  currentMatch(playerId: number): PresenceMatch | null {
    return this.states.get(playerId)?.matches[0] ?? null
  }

  /** 只读查询某玩家的当前状态；未知玩家返回 unknown。 */
  phaseOf(playerId: number): PresenceState {
    return this.states.get(playerId)?.state ?? 'unknown'
  }
}

/** 覆盖集合按规范化键比较：容忍大小写与端口写法差异，避免漏判覆盖而误判离线。 */
function isCoveredAddress(covered: ReadonlySet<string>, address: string): boolean {
  if (covered.has(address)) {
    return true
  }
  const normalized = toServerKey(address)
  if (!normalized) {
    return false
  }
  if (covered.has(normalized)) {
    return true
  }
  for (const entry of covered) {
    if (toServerKey(entry) === normalized) {
      return true
    }
  }
  return false
}

function serverAddressSetChanged(previous: PresenceMatch | null, next: PresenceMatch | null): boolean {
  if (!previous || !next) {
    return previous !== next
  }
  return previous.serverAddress !== next.serverAddress
}
