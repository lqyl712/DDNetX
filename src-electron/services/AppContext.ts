import { IPC } from '@shared/contracts'
import { ConfigService } from './Config'
import { bootstrapLocalData } from './BootstrapData'
import { AppDatabase } from './Database'
import { openAppDatabase } from './DatabaseBootstrap'
import { ChatLogService } from './ChatLog'
import { GameLogService } from './GameLogService'
import { DdnetApiService } from './DdnetApi'
import { HistoryService } from './History'
import { HttpClient } from './HttpClient'
import { NotificationService } from './Notifications'
import { AppPaths } from './Paths'
import { PlayerIndexService } from './PlayerIndex'
import { PlayerPointsService } from './PlayerPoints'
import { PresenceService } from './Presence'
import { ServerPingService } from './ServerPing'
import { SettingsService } from './Settings'
import { UpdateService } from './Updater'
import { WatchlistService } from './Watchlist'
import { IdentityResolver } from './identity/Resolver'
import { WindowManager } from './WindowManager'
import { installLogSink, sweepLogFiles } from '../kernel/log-bootstrap'

/** 历史事件清理间隔（24 小时）。 */
const HISTORY_CLEANUP_INTERVAL_MS = 24 * 60 * 60_000

export interface CreateAppContextOptions {
  rootDir: string
  userDataPath: string
  version: string
  platform?: NodeJS.Platform
  isPackaged?: boolean
  resourcesPath?: string
}

export class AppContext {
  readonly paths: AppPaths
  readonly database: AppDatabase
  readonly settings: SettingsService
  readonly config: ConfigService
  readonly watchlist: WatchlistService
  readonly identity: IdentityResolver
  readonly history: HistoryService
  readonly chatLog: ChatLogService
  readonly gameLog: GameLogService
  readonly notifications: NotificationService
  readonly http: HttpClient
  readonly playerIndex: PlayerIndexService
  readonly api: DdnetApiService
  readonly playerPoints: PlayerPointsService
  readonly serverPing: ServerPingService
  readonly presence: PresenceService
  readonly updater: UpdateService
  readonly windowManager: WindowManager
  private backgroundStarted = false
  private historyCleanupTimer: NodeJS.Timeout | null = null
  private updateCheckTimer: NodeJS.Timeout | null = null

  private constructor(private readonly options: CreateAppContextOptions) {
    this.paths = new AppPaths({
      rootDir: options.rootDir,
      userDataPath: options.userDataPath,
      version: options.version,
      platform: options.platform,
      isPackaged: options.isPackaged,
      resourcesPath: options.resourcesPath
    })
    // 组合根：打开即完成「迁移 + v1→v2 身份回填」。
    // 回填不在 Database 内部直接调用，避免基础设施层反向依赖领域层；
    // 但生产环境的唯一入口必须是这个函数，否则会留下「表建好、旧数据没搬」的半成品。
    this.database = openAppDatabase(this.paths.getDatabasePath())
    this.settings = new SettingsService(this.paths)
    this.config = new ConfigService(this.paths)
    this.watchlist = new WatchlistService(this.database, this.settings, this.config)
    this.identity = new IdentityResolver(this.database)
    this.history = new HistoryService(this.database, this.settings)
    this.chatLog = new ChatLogService(this.database, this.settings)
    this.gameLog = new GameLogService(
      { appDataDir: this.paths.getDdnetDataDir() },
      this.chatLog,
      this.paths,
      this.settings,
      // join/leave/finish 落 presence_events：好友动态需要日志侧的实时事实。
      this.history
    )
    this.notifications = new NotificationService(this.database, this.settings)
    this.http = new HttpClient(this.database)
    this.playerIndex = new PlayerIndexService(this.database, this.paths, this.http, this.settings)
    this.api = new DdnetApiService(this.http, this.settings, this.playerIndex)
    this.playerPoints = new PlayerPointsService(this.api, this.http)
    this.serverPing = new ServerPingService()
    this.presence = new PresenceService(
      this.api,
      this.watchlist,
      this.history,
      this.notifications,
      this.database,
      this.settings
    )
    this.windowManager = new WindowManager(this.paths, this.settings.get())
    this.updater = new UpdateService({ paths: this.paths })
  }

  static async create(options: CreateAppContextOptions): Promise<AppContext> {
    // 阶段标记：异常抛出时能定位到具体哪一步。
    // 这是「双击无反应」类问题的唯一线索来源——打包后没有控制台。
    let stage = 'new AppContext（构造各服务）'
    try {
      return await AppContext.createInner(options, (next) => {
        stage = next
      })
    } catch (error) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      throw new Error(`启动阶段「${stage}」失败 —— ${detail}`, { cause: error })
    }
  }

  private static async createInner(
    options: CreateAppContextOptions,
    setStage: (stage: string) => void
  ): Promise<AppContext> {
    setStage('database.open（迁移 + identity 回填）')
    const context = new AppContext(options)
    setStage('settings.load')

    await context.settings.load()
    context.paths.setConfigPath(context.settings.getConfigPath())
    setStage('installLogSink')
    // 日志出口装配：console + 按天轮转文件（保留 7 天）。
    // 尽早装配，让后续所有初始化日志都进文件；失败时降级 console，不阻塞启动。
    try {
      installLogSink({ dir: context.paths.getLogsDir(), prefix: 'ddnetx', keepDays: 7 })
      sweepLogFiles()
    } catch {
      // 目录不可写等情况：继续用 console，不影响启动。
    }
    setStage('bootstrapLocalData')
    await bootstrapLocalData(
      context.settings,
      context.config,
      context.watchlist,
      context.database
    )
    context.windowManager.updateSettings(context.settings.get())
    context.windowManager.setStartAtLoginListener(async (enabled) => {
      const updated = await context.settings.update({ startAtLogin: enabled })
      context.windowManager.updateSettings(updated)
    })
    context.notifications.setPresenter((notification) => {
      context.windowManager.showNotification(notification.title, notification.body)
      context.windowManager.send(IPC.eventNotification, notification)
    })
    context.playerIndex.setProgressListener((progress) => {
      context.windowManager.send(IPC.eventSyncProgress, progress)
    })
    context.presence.setSnapshotListener((snapshot) => {
      context.windowManager.send(IPC.eventPresenceChanged, snapshot)
      // 在线好友数变了，托盘菜单的「在线好友 N」也要跟着变。
      // updateTrayMenu 内部只读缓存、不做 IO，每帧调用可接受（默认 5s 一帧）。
      context.windowManager.updateTrayMenu()
    })
    context.presence.setProgressListener((progress) => {
      context.windowManager.send(IPC.eventSyncProgress, progress)
    })
    context.presence.setPlayerIndexLookup((name) => context.playerIndex.hasName(name))
    // 托盘菜单的「在线好友 N」：只读 presence 已经算好的缓存快照，
    // 不做任何查询/网络请求（updateTrayMenu 是高频同步路径）。
    // 快照还没产生时返回 null → 菜单项整项跳过，不显示 0（0 会被误读成「没人在线」）。
    context.windowManager.setOnlineFriendsGetter(() => {
      const snapshot = context.presence.cachedSnapshot()
      if (!snapshot) {
        return null
      }
      return snapshot.watched.filter((entry) => entry.state === 'online').length
    })
    // 托盘菜单的「检查更新」：与启动时的静默检查走同一个 updater，
    // 但不依赖 8 秒延迟与 autoUpdateEnabled 开关 —— 这是用户显式动作。
    //
    // check() 内部已经把所有错误吞成 status='error' 并回调 listener，
    // 这里再挂 catch 只是兜底（例如 listener 自身抛错），避免变成 unhandledRejection。
    context.windowManager.setCheckUpdateHandler(() => {
      void context.updater.check().catch((error: unknown) => {
        context.windowManager.updateUpdateMenuItem(context.updater.getState())
        void error
      })
    })
    setStage('updater.init')
    await context.updater.init()
    context.updater.setListener((state) => {
      context.windowManager.send(IPC.eventUpdateState, state)
      context.windowManager.updateUpdateMenuItem(state)
    })
    setStage('完成')
    return context
  }

  /** 启动后延迟做一次静默更新检查，并在用户开启自动更新时周期复查。 */
  startUpdateCheck(): void {
    if (!this.settings.get().autoUpdateEnabled) {
      return
    }

    const runCheck = () => {
      void this.updater.check().catch(() => undefined)
    }

    this.updateCheckTimer = setTimeout(runCheck, 8_000)
    this.updateCheckTimer.unref?.()
  }

  startBackgroundServices(): void {
    if (this.backgroundStarted) {
      this.restartBackgroundServices()
      return
    }

    this.backgroundStarted = true
    this.presence.start(this.settings.get().presenceRefreshSeconds * 1000)
    // 日志管线：进程探测 + tail + 解析 + 聊天落库。
    // 缺了这行，chat_messages 表永远是空的——2026-12-08 接线审计发现的漏接。
    this.gameLog.start()
    this.purgeExpiredRows()
    // 一个定时器同时驱动四套保留期：历史事件、聊天、通知、HTTP 缓存。
    // 不新建全局定时器是硬约束——多一个 timer 就多一个 dispose 漏点。
    this.historyCleanupTimer = setInterval(() => this.purgeExpiredRows(), HISTORY_CLEANUP_INTERVAL_MS)
    this.historyCleanupTimer.unref?.()
  }

  /**
   * 统一保留期清理：所有「会无限增长」的表都必须在同一个地方清。
   *
   * 四张表各有各的口径：
   *   - presence_events / finish_events / rank_snapshots / player_sessions → historyRetentionDays（默认 90）
   *   - chat_messages → chatRetentionDays（默认 7）
   *   - notifications → 与历史同口径（默认 90 天；此前**全仓没有任何 DELETE**，只增不减）
   *   - player_cache → 按行内 expires_at 淘汰（过期行读不到，但不清就永远占着磁盘）
   * 任何一项失败都不影响其余项，也不打断定时器。
   */
  private purgeExpiredRows(): void {
    try {
      this.history.purgeExpired()
    } catch {
      // best effort
    }
    try {
      this.chatLog.purgeExpired()
    } catch {
      // best effort
    }
    try {
      this.notifications.purgeExpired(this.settings.get().historyRetentionDays)
    } catch {
      // best effort
    }
    try {
      this.http.purgeExpiredCache()
    } catch {
      // best effort
    }
  }

  restartBackgroundServices(): void {
    if (!this.backgroundStarted) {
      return
    }
    this.presence.start(this.settings.get().presenceRefreshSeconds * 1000)
  }

  async dispose(): Promise<void> {
    this.backgroundStarted = false
    try {
      this.gameLog.stop()
    } catch {
      // 关闭顺序不影响退出；tail 停不下来也不该阻塞 dispose。
    }
    if (this.historyCleanupTimer) {
      clearInterval(this.historyCleanupTimer)
      this.historyCleanupTimer = null
    }
    if (this.updateCheckTimer) {
      clearTimeout(this.updateCheckTimer)
      this.updateCheckTimer = null
    }
    this.presence.stop()
    this.purgeExpiredRows()
    this.windowManager.destroy()
    this.database.close()
  }
}
