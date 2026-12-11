/**
 * PresenceService —— 在线状态服务的**唯一对外门面**。
 *
 * 拆解历史（W1）：这个文件原本 1260 行，同时承担状态机、双引擎适配、改名启发式、
 * 通知+历史+会话副作用、快照投影。现在按职责拆成五个模块，本文件只保留
 * 「一轮刷新怎么编排」这一件事：
 *
 *   presence-core.ts           类型 / 去抖阈值 / identity 映射 / 双引擎差异（纯函数）
 *   PresenceTracker.ts         legacy 状态机（pure 引擎的回滚底本）
 *   PresenceProjector.ts       legacy/shadow/pure 三模式适配 + 快照投影
 *   RenameDetector.ts          改名启发式 + 别名缓存
 *   PresenceSideEffects.ts     history / notifications / session 写入
 *   PresenceRefreshScheduler.ts 定时器 + 单飞 + force 语义
 *
 * 拆分不改对外形状：所有原本从这里导出的符号仍在（re-export），
 * AppContext 的接线与现有测试的 import 路径全部保持不变。
 */
import type {
  PresenceMatch,
  PresenceSnapshot,
  PresenceState,
  PresenceEngineMode,
  SyncProgress,
  WatchPlayer
} from '@shared/contracts'
import type { AppDatabase } from './Database'
import type { DdnetApiService } from './DdnetApi'
import type { HistoryService } from './History'
import type { NotificationService } from './Notifications'
import type { SettingsService } from './Settings'
import type { WatchlistService } from './Watchlist'
import { FULL_SNAPSHOT, missThresholdFor, type SnapshotCoverage } from './presence-core'
import { PresenceProjector } from './PresenceProjector'
import { PresenceRefreshScheduler } from './PresenceRefreshScheduler'
import { PresenceSideEffects } from './PresenceSideEffects'
import { PresenceTracker } from './PresenceTracker'
import { RenameDetector, buildClientIndex, findMatches } from './RenameDetector'

// ── 对外 re-export：保持既有 import 路径可用 ────────────────────────────
export {
  DEFAULT_MISS_THRESHOLD,
  FULL_SNAPSHOT,
  diffTransitions,
  missThresholdFor,
  toIdentityId,
  toPlayerId
} from './presence-core'
export type {
  PresenceObservation,
  PresenceTransition,
  PresenceTransitionType,
  SnapshotCoverage,
  TransitionDiff
} from './presence-core'
export { PresenceTracker } from './PresenceTracker'
export { PresenceProjector } from './PresenceProjector'
export { PresenceSideEffects } from './PresenceSideEffects'
export { PresenceRefreshScheduler } from './PresenceRefreshScheduler'
export {
  RenameDetector,
  buildClientIndex,
  detectRename,
  findMatches,
  hasStrongRenameSignal,
  isBlacklisted,
  matchClients,
  sameSkin,
  toMatch
} from './RenameDetector'
export type {
  ClientMatchIndex,
  IndexedClient,
  PlayerIndexLookup,
  RenameAlias,
  RenameCandidate,
  ResolveResult
} from './RenameDetector'

export class PresenceService {
  private readonly tracker = new PresenceTracker()
  private readonly selfTracker = new PresenceTracker()
  private readonly projector = new PresenceProjector()
  private readonly renames = new RenameDetector()
  private readonly sideEffects: PresenceSideEffects
  private readonly scheduler: PresenceRefreshScheduler
  private currentSnapshot: PresenceSnapshot | null = null
  private snapshotListener: ((snapshot: PresenceSnapshot) => void) | null = null
  private progressListener: ((progress: SyncProgress) => void) | null = null

  constructor(
    private readonly api: DdnetApiService,
    private readonly watchlist: WatchlistService,
    private readonly history: HistoryService,
    private readonly notifications: NotificationService,
    private readonly database: AppDatabase,
    private readonly settings: SettingsService
  ) {
    this.sideEffects = new PresenceSideEffects(database, history, notifications)
    this.scheduler = new PresenceRefreshScheduler(
      (options) => this.performRefresh(options),
      (error) => {
        const message = error instanceof Error ? error.message : String(error)
        this.emitProgress('error', message)
      }
    )
  }

  /**
   * 注入玩家索引核对函数：传入候选名，返回该名字是否存在于玩家索引中。
   * 用于改名判定时的强佐证 —— 玩家索引未就绪时返回 null（跳过佐证，不影响判定）。
   */
  setPlayerIndexLookup(lookup: ((name: string) => boolean) | null): void {
    this.renames.setPlayerIndexLookup(lookup)
  }

  setSnapshotListener(listener: ((snapshot: PresenceSnapshot) => void) | null): void {
    this.snapshotListener = listener
  }

  setProgressListener(listener: ((progress: SyncProgress) => void) | null): void {
    this.progressListener = listener
  }

  start(intervalMs = 30_000): void {
    this.scheduler.start(intervalMs)
  }

  stop(): void {
    this.scheduler.stop()
  }

  async snapshot(): Promise<PresenceSnapshot> {
    if (!this.currentSnapshot) {
      return this.refresh()
    }
    return this.currentSnapshot
  }

  /**
   * 刷新在线状态。
   *
   * `force` 只应在用户手动点刷新时传 true；后台定时器一律 false，
   * 让 HttpClient 的 TTL 缓存生效（E1 实测：写死 force:true 是 792 MB/h 流量的直接原因）。
   *
   * force 与 in-flight 的交互规则见 PresenceRefreshScheduler 的头部注释：
   * force 请求绝不复用非 force 的 in-flight（那等于把用户操作静默降级成缓存命中）。
   */
  refresh(options: { force?: boolean } = {}): Promise<PresenceSnapshot> {
    return this.scheduler.refresh(options)
  }

  private async performRefresh(options: { force?: boolean } = {}): Promise<PresenceSnapshot> {
    const watched = (await this.watchlist.list()).filter((player) => player.enabled)
    // 独立 cacheKey：presence 用自己的节拍（默认 5s）刷新，
    // 若与服务器页共用 'servers' 键，会把对方 60s 的 TTL 压到 5s（隐形的流量回归）。
    // 独立 TTL 绑定 presenceRefreshSeconds，而不是 serverRefreshSeconds。
    const result = await this.api.getServers(
      { limit: 100_000, force: options.force },
      { ttlMs: this.settings.get().presenceRefreshSeconds * 1000, cacheKey: 'servers:presence' }
    )
    const clientIndex = buildClientIndex(result.servers)

    // ── 覆盖范围：由数据源真实告知，不再硬编码 true ────────────────────
    //
    // 旧实现这里写死 `const complete = true`，理由是「当前一次拉全量 servers.json」。
    // 但那是一个**隐含假设**：一旦 getServers 因 limit/offset/过滤条件变成分片返回，
    // 硬编码的 true 就会把「没看见」当成「不在」，直接产出假离线转移。
    // 现在由 ServerQueryResult.complete 驱动（shared/contracts.ts），
    // 并且 complete=false 时把实际覆盖的服务器键一起交给判定层。
    // 注意 `=== true`：数据源/老缓存没有该字段时按**不完整**处理（最保守）。
    // 缺失字段当成 true 会立刻复活「把看不见当成离线」的 bug。
    const complete = result.complete === true
    const coverage: SnapshotCoverage = {
      complete,
      ...(complete || !result.coveredKeys ? {} : { servers: new Set(result.coveredKeys) })
    }

    this.sideEffects.refreshOpenSessions()
    const settings = this.settings.get()
    const blacklist = settings.renameBlacklist ?? []
    const missThreshold = missThresholdFor(settings.presenceRefreshSeconds * 1000)
    const watchedNames = new Set(watched.map((player) => player.name.trim().toLowerCase()))
    const renames: Array<{ playerId: number; from: string; to: string; match: PresenceMatch }> = []
    const observations = watched.map((player) => {
      const resolved = this.renames.resolve(
        player,
        result.servers,
        clientIndex,
        watchedNames,
        blacklist,
        this.tracker.currentMatch(player.id)
      )
      const match = resolved.matches[0]
      if (resolved.rename && match) {
        renames.push({
          playerId: player.id,
          from: resolved.rename.from,
          to: resolved.rename.to,
          match
        })
      }
      return {
        playerId: player.id,
        name: player.name,
        clan: player.clan,
        matches: resolved.matches
      }
    })

    for (const observation of observations) {
      const match = observation.matches[0]
      if (match) {
        this.sideEffects.openSession(
          observation.playerId,
          match.serverAddress,
          match.serverName,
          match.map,
          match.gameType
        )
      }
    }

    const now = new Date()
    // 旧实现永远先跑。它既是 legacy / shadow 模式的唯一驱动源，也是 pure 模式的可回滚底本：
    // 无论开关怎么切，PresenceTracker 的内部状态都保持连续，随时切回 legacy 都不会丢状态。
    const legacyTransitions = this.tracker.apply(observations, now, missThreshold, coverage)
    const engineMode = this.projector.resolveEngineMode(settings)
    const projected = this.projector.project({
      observations,
      legacyTransitions,
      legacySnapshot: this.tracker.snapshot(watched, result.source, now, complete),
      coverage,
      missThreshold,
      now
    })
    const transitions = projected.transitions

    for (const transition of transitions) {
      this.sideEffects.record(transition)
    }

    for (const rename of renames) {
      this.sideEffects.recordRename(rename.playerId, rename.from, rename.to, rename.match)
    }

    const identity = settings.identity
    const selfPlayer = createSelfPlayer(identity)
    if (selfPlayer) {
      this.selfTracker.apply(
        [
          {
            playerId: selfPlayer.id,
            name: selfPlayer.name,
            clan: selfPlayer.clan,
            matches: findMatches(selfPlayer, result.servers, clientIndex)
          }
        ],
        now,
        missThreshold,
        coverage
      )
    } else {
      this.selfTracker.reset()
    }

    const selfEntry = selfPlayer
      ? this.selfTracker.snapshot([selfPlayer], result.source, now, complete).watched[0] ?? null
      : null
    const selfServerAddress = selfEntry?.matches[0]?.serverAddress
    const selfServer = selfServerAddress
      ? result.servers.find((server) => server.address === selfServerAddress) ?? null
      : null
    this.currentSnapshot = {
      ...projected.snapshot,
      self: selfEntry,
      selfServer
    }
    this.snapshotListener?.(this.currentSnapshot)
    void engineMode
    return this.currentSnapshot
  }

  /**
   * 只读诊断：当前引擎模式 + 两个引擎各自对某玩家的判定。
   *
   * 观察期（shadow）需要能把「日志里的 CONFLICT」和「此刻两侧到底是什么状态」对上，
   * 只读探针比翻日志可靠。不返回可变引用：外部拿不到 tracker / pureState。
   */
  engineDiagnostics(playerId: number): {
    mode: PresenceEngineMode | null
    legacy: PresenceState
    pure: PresenceState
    pureVersion: number
  } {
    return {
      mode: this.projector.mode,
      legacy: this.tracker.phaseOf(playerId),
      pure: this.projector.purePhaseOf(playerId),
      pureVersion: this.projector.pureVersion
    }
  }

  private emitProgress(state: SyncProgress['state'], message: string): void {
    this.progressListener?.({
      task: 'presence',
      state,
      message,
      updatedAt: new Date().toISOString()
    })
  }
}

function createSelfPlayer(identity: { playerName: string; clan: string; source: 'config' | 'manual' }): WatchPlayer | null {
  if (!identity.playerName.trim()) {
    return null
  }
  const timestamp = '1970-01-01T00:00:00.000Z'
  return {
    id: 0,
    name: identity.playerName,
    clan: identity.clan,
    category: '',
    note: '',
    enabled: true,
    starred: false,
    starGroup: '',
    source: identity.source,
    createdAt: timestamp,
    updatedAt: timestamp
  }
}

void FULL_SNAPSHOT
