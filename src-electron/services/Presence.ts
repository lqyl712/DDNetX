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
 *
 * ── 为什么 complete 不能用分页参数推导（2026-12-11 实测） ──────────────
 *
 * 旧实现：getServers 用 `sorted.length <= limit` 推导 complete，而 presence 调用时
 * 传 limit: 100_000 —— 1433 台恒小于它，complete 是**恒真表达式**，等于常量 true。
 * 分页参数回答不了「这一帧看过哪些服务器」，那是逻辑上的断裂，必须修。
 * 因此本文件用 ServerQueryResult.reportedKeys / reportedCount 构造覆盖范围。
 *
 * ── 但必须如实记录：修完之后，线上判定没有任何变化 ────────────────────
 *
 * 真实 master1.ddnet.org 的 servers.json 里 1433 台服务器的 info.clients
 * **全部存在**：290 台非空、1143 台是空数组，**没有一台缺这个字段**。
 * 空数组是 master 明确报告的「这台服没人」，不是「未知」——
 * 抽样 30 台空数组服务器做 UDP 直查：22 台确实 0 人，8 台无响应，
 * **没有一台是「master 说空、实际有人」**。
 *
 * 于是 clientsReported 恒为 true、reportedCount === 服务器总数、complete 仍然恒为 true。
 * 实测 refresh 四次：reportedServers=1435、unknownCount=148、offline=0。
 * 也就是说 R1（覆盖度断裂）在当前官方数据源上的**实际影响被高估了**。
 *
 * **当前假离线的真实主因是 R2**：本地离线去抖窗口（15s）短于上游单服 clients
 * 的刷新周期（几十秒级，实测同一台服连续 32.5 秒列表完全不变）——
 * 玩家还在，只是那一帧的列表还没刷新。
 *
 * 保留 reportedKeys 接线仍然正确：它把「判定依据」从分页参数换成了数据源的
 * 真实报告，为未来缺字段的数据源（镜像 / 0.7）留出判别能力；
 * 只是不要误以为它修好了当前的假离线。
 */
import type {
  PresenceMatch,
  PresenceSnapshot,
  PresenceState,
  PresenceEngineMode,
  SyncProgress,
  WatchPlayer
} from '@shared/contracts'
import { Logger } from '../utils/logger'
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
  private readonly logger = new Logger('PresenceService')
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
   * 同步读取**当前已有**的快照；没有就返回 null，**绝不触发刷新**。
   *
   * 与 `snapshot()` 的区别：后者在无快照时会 await 一次完整 refresh（网络 + DB），
   * 那是异步、昂贵、且有副作用的。托盘菜单这类高频同步渲染路径不能用它 ——
   * 每打开一次右键菜单就发一轮 servers.json 请求是不可接受的。
   * 返回 null 时调用方应跳过对应 UI，而不是显示 0（0 会被误读成「一个好友都不在线」）。
   */
  cachedSnapshot(): PresenceSnapshot | null {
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
    //
    // 现在要**两个条件同时成立**才算「可以判离线」：
    //   1. result.complete —— 分页完整（无过滤、从头取、未截断）；
    //   2. reportedCount > 0 —— 数据源这一帧确实报告过 clients。
    // 缺任一都不能判离线：只有分页完整但没人报 clients 时，
    // 「没看见」纯粹是数据源覆盖不足，必须落 unknown。
    //
    // 另外两个细节不能省：
    //   - `=== true`：数据源/老缓存没有 complete 字段时按**不完整**处理（最保守）；
    //   - reportedKeys 与 coveredKeys **取并集**：前者回答「谁的 clients 可信」，
    //     后者回答「分页截断时这一页取到了谁」，只留一个都会漏判覆盖。
    //     即使 complete=true，只要 servers 给出，判定层也会用它收窄 ——
    //     分页完整 ≠ 覆盖完整（真实数据里两者目前恰好等价，见文件头实测注记）。
    //
    // 老数据源/老缓存没有这两个字段时 `?? 0` 会让 complete 变成 false —— 这是**故意**的：
    // 与「complete 字段缺失按不完整处理」同一条纪律，缺失一律当最保守。
    // 把缺失当成「覆盖完整」会立刻复活假离线 bug。
    const reportedCount = result.reportedCount ?? result.reportedKeys?.length ?? 0
    const complete = result.complete === true && reportedCount > 0
    const covered = new Set<string>(result.reportedKeys ?? [])
    for (const key of result.coveredKeys ?? []) {
      covered.add(key)
    }
    const coverage: SnapshotCoverage = { complete, ...(covered.size > 0 ? { servers: covered } : {}) }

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

    // ── 会话起点 → 好友动态的 online 记录 ────────────────────────────
    //
    // 为什么不能只靠状态转移：玩家**首次**被观测到时 tracker 只建立基线、
    // 不产生 online 转移；而 openSessionPlayerIds 在启动时由 refreshOpenSessions()
    // 从 player_sessions 重建，所以「已经在线的玩家」永远不会再产生 online 转移。
    // 结果是：好友连续在线几小时，动态里一条记录都没有（historyTotal = 0）。
    //
    // 修法：把「会话被新打开」当作 online 历史的唯一触发点。它天然满足三件事：
    //   ① 不漏 —— 首次观测即写；② 不重复 —— 已开着的会话返回 false；
    //   ③ 重启不刷屏 —— refreshOpenSessions() 重建后已在线的玩家不会重写。
    for (const observation of observations) {
      const match = observation.matches[0]
      if (!match) {
        continue
      }
      const opened = this.sideEffects.openSession(
        observation.playerId,
        match.serverAddress,
        match.serverName,
        match.map,
        match.gameType
      )
      if (opened) {
        // 带齐 serverAddress / serverName / map / gameType：首页要显示地图名。
        this.recordSessionStartHistory(observation.playerId, observation.name, match)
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
    // ── 采集健康度：让「unknown 到底是覆盖不足还是玩家真没了」可观测 ──────
    //
    // **只有 unknownCount 在当前数据源上有诊断价值。**
    // 2026-12-11 实测：真实 master1.ddnet.org 的 1433 台服务器 info.clients 全部存在，
    // 于是 reportedServers 恒等于服务器总数（实测 1435，含分页重复），
    // 它不会因为「覆盖不足」而变小 —— 不要据它判断覆盖是否充足。
    // 只有 reportedServers 明显小于服务器总数时，才说明数据源缺字段。
    //
    // 当前假离线的主因也不是覆盖度，而是本地去抖窗口（15s）短于上游单服
    // clients 的刷新周期（几十秒级）：玩家还在，只是那一帧的列表还没刷新。
    const unknownCount = projected.snapshot.watched.filter((entry) => entry.state === 'unknown').length
    this.currentSnapshot = {
      ...projected.snapshot,
      self: selfEntry,
      selfServer,
      reportedServers: reportedCount,
      unknownCount
    }
    this.snapshotListener?.(this.currentSnapshot)
    void engineMode
    return this.currentSnapshot
  }

  /**
   * 忘记一个玩家的全部在线状态（关注被移除时调用）。
   *
   * 调用时机：`watch_players` 行删除之后。此时 player_sessions 已被级联删除，
   * 但 tracker / selfTracker / sideEffects 里还留着该 playerId。
   * 不清掉的话，下一轮刷新仍会为它产出 offline 转移，
   * 进而用已删除的 player_id 往 presence_events 插一行 →
   * 外键约束失败 → 异常冒出 → **整轮刷新失败**（所有玩家的状态一起冻结）。
   *
   * 为什么不用 tracker.reset()：那会清掉所有玩家的状态，包括仍在关注的人；
   * 它们下一轮会被当成「首次观测」重建基线，期间不产生任何转移。
   *
   * selfTracker 里的 id 0 是「自己」，与 watch_players 的 rowid 不冲突，
   * 但这里仍然按同一个 id 清一次：传 0 时语义就是「清掉自己的状态」，无害且更可预测。
   */
  forgetPlayer(playerId: number): void {
    this.tracker.forget(playerId)
    this.selfTracker.forget(playerId)
    this.sideEffects.forget(playerId)
    // 快照里的这一条也要摘掉，否则下一次 snapshot() 返回旧快照时它还在（已删除的玩家）。
    if (this.currentSnapshot) {
      this.currentSnapshot = {
        ...this.currentSnapshot,
        watched: this.currentSnapshot.watched.filter((entry) => entry.playerId !== playerId)
      }
    }
  }

  /**
   * 写一条「会话开始」的 online 历史（含地图名）。
   *
   * 与 PresenceSideEffects.record() 的 online 分支互斥：两边都以
   * `openSession()` 的返回值（是否新打开）为准，所以同一次上线只会写一条。
   * 失败只记日志，绝不让单条历史拖垮整轮刷新 —— 与 sideEffects.safe() 同一条纪律。
   */
  private recordSessionStartHistory(playerId: number, playerName: string, match: PresenceMatch): void {
    try {
      this.history.record({
        playerId,
        playerName,
        type: 'online',
        serverAddress: match.serverAddress,
        serverName: match.serverName,
        map: match.map
      })
    } catch (error) {
      this.logger.warn('会话开始的 online 历史写入失败（已隔离）', { playerId }, error)
    }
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
