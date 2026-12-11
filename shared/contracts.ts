export type DataSourceMode = 'auto' | 'official' | 'mirror' | 'offline'
export type WatchlistMode = 'independent' | 'config'

/**
 * 在线状态判定引擎的接线模式。
 *
 * - `legacy`：旧实现 `PresenceTracker` 驱动一切，纯引擎完全旁路。默认值，行为与接线前逐字节一致。
 * - `shadow`：仍由旧实现驱动，纯引擎并行跑一遍并**只做差异对比**（写 WARN 日志），不改变任何输出。
 * - `pure`：纯引擎 `reducePresence` 驱动状态与转移，旧实现退居旁路。
 *
 * 见 docs/architecture/WIRING-PLAN.md 第三节的开关表。
 */
export type PresenceEngineMode = 'legacy' | 'shadow' | 'pure'
export type IdentitySource = 'config' | 'manual'
export type PresenceState = 'online' | 'offline' | 'unknown'
export type NotificationType =
  | 'presence-online'
  | 'presence-offline'
  | 'server-change'
  | 'rank-milestone'
  | 'points-milestone'
  | 'finish'

export interface AppError {
  code: string
  message: string
  retryable: boolean
  details?: unknown
}

export type Result<T> =
  | {
      ok: true
      data: T
    }
  | {
      ok: false
      error: AppError
    }

export interface PlayerIdentity {
  playerName: string
  clan: string
  source: IdentitySource
}

export interface RenameBlacklistEntry {
  name: string
  clan: string
}

export interface NotificationSettings {
  enabled: boolean
  online: boolean
  offline: boolean
  serverChange: boolean
  milestones: boolean
  finishes: boolean
  quietHoursEnabled: boolean
  quietHoursStart: string
  quietHoursEnd: string
}

export interface AppSettings {
  version: number
  locale: 'zh-CN'
  theme: 'light' | 'dark' | 'system'
  identity: PlayerIdentity
  watchlistMode: WatchlistMode
  dataSourceMode: DataSourceMode
  serverRefreshSeconds: number
  playerRefreshSeconds: number
  mapRefreshSeconds: number
  rankRefreshSeconds: number
  presenceRefreshSeconds: number
  renameBlacklist: RenameBlacklistEntry[]
  minimizeToTray: boolean
  startAtLogin: boolean
  notifications: NotificationSettings
  fullPlayerIndexEnabled: boolean
  /** 关注玩家历史事件 / 排行的本地保留天数（与聊天保留期相互独立）。 */
  historyRetentionDays: number
  /** 聊天与日志派生数据的本地保留天数，默认 7，夹紧到 [1, 90]。 */
  chatRetentionDays: number
  joinPreferred: 'ddnet' | 'steam' | 'auto'
  /** 启动时静默检查更新 */
  autoUpdateEnabled: boolean
  /**
   * 在线状态判定引擎：legacy=旧实现；shadow=旧实现驱动+新引擎旁路对比；pure=新引擎驱动。
   *
   * 声明为可选是为了让渲染进程的 SettingsForm 与测试夹具不必立刻补字段：
   * 主进程侧 DEFAULT_SETTINGS 与 zod 枚举保证落盘与运行时永远是三个具体值之一，
   * 消费方按「settings.presenceEngine ?? 'legacy'」读取即可，与默认 legacy 等价。
   */
  presenceEngine?: PresenceEngineMode
}

export interface WatchPlayer {
  id: number
  name: string
  clan: string
  category: string
  note: string
  enabled: boolean
  starred: boolean
  starGroup: string
  source: 'config' | 'manual'
  createdAt: string
  updatedAt: string
}

export interface WatchPlayerInput {
  name: string
  clan?: string
  category?: string
  note?: string
  enabled?: boolean
  starred?: boolean
  starGroup?: string
}

export interface ServerClient {
  name: string
  clan: string
  country: number
  score: number
  isPlayer: boolean
  afk: boolean
  team: number
  skin: {
    name: string
    colorBody?: number
    colorFeet?: number
  } | null
}

export interface ServerInfo {
  address: string
  addresses: string[]
  name: string
  location: string
  gameType: string
  clientScoreKind?: 'points' | 'time' | 'unknown'
  version: string
  map: string
  mapSha256: string
  maxPlayers: number
  maxClients: number
  passworded: boolean
  requiresLogin: boolean
  playerCount: number
  clients: ServerClient[]
}

/** 服务器列表排序方式：人数优先（默认）/ 延迟 / 名称 / 地区。 */
export type ServerSort = 'players' | 'ping' | 'name' | 'location'

export interface ServerQuery {
  search?: string
  location?: string
  community?: string
  gameType?: string
  map?: string
  onlineOnly?: boolean
  sort?: ServerSort
  limit?: number
  offset?: number
  force?: boolean
}

export interface ServerQueryResult {
  servers: ServerInfo[]
  total: number
  updatedAt: string
  source: 'official' | 'mirror' | 'cache'
  /**
   * 本次结果是否覆盖全部已知服务器；false 时消费者不得据此判定离线。
   *
   * 数据源可能只回一部分服务器（master 的 clients 覆盖 441/1432，见
   * docs/architecture/baseline/E1-BASELINE.md），分页/分片也会截断结果。
   * 只有 complete = true 的快照才能把「没看到玩家」解释成「玩家离线」。
   */
  complete: boolean
  /** complete=false 时，本次实际覆盖的服务器 key（host:port） */
  coveredKeys?: string[]
}

/** 单次 UDP 探测的结果判定。 */
export type PingOutcome =
  | 'ok'
  | 'timeout'
  | 'refused'
  | 'unreachable'
  | 'dns-failed'
  | 'protocol-mismatch'

/** 单个服务器的 UDP 探测结果。 */
export interface ServerPingResult {
  address: string
  /** 往返延迟（毫秒）；仅 outcome = 'ok' 时有值，其余一律为 null。 */
  ping: number | null
  /** 失败原因，用于区分「服务器不回」「被拒绝」「本机无路由」「DNS 失败」「协议不符」。 */
  outcome: PingOutcome
}

export interface PlayerSearchResult {
  player: PlayerSummary | null
  top10: PlayerSummary[]
  source: 'local' | 'mirror' | 'official' | 'cache'
}

export interface PlayerSummary {
  name: string
  points: number
  rank: number | null
  teamPoints: number
  teamRank: number | null
  personalPoints: number
  personalRank: number | null
}

export interface PlayerPoints {
  name: string
  points: number
  rank: number | null
  fetchedAt: string
  source: 'official' | 'mirror' | 'cache' | 'unavailable'
}

export interface RankValue {
  rank: number | null
  points: number
  total?: number
}

export interface FinishRecord {
  timestamp: number
  map: string
  time: number
  country: string
  type: string
}

export interface ActivityDay {
  date: string
  hoursPlayed: number
}

export interface PlayerMapProgress {
  name: string
  type: string
  finishes: number
  points: number
  rank: number | null
  teamRank: number | null
  firstFinish: number | null
  bestTime: number | null
}

export interface PlayerMapTypeProgress {
  type: string
  /** 该难度所有地图的过图次数累加 */
  finishes: number
  /** 该难度玩家已完成（finishes > 0）的地图张数 */
  completed: number
  /** 该难度地图总张数 */
  total: number
  /** 该难度玩家已获得的积分（取自官方 types[X].points.points） */
  pointsEarned: number
  /** 该难度地图满分（取自官方 types[X].points.total） */
  pointsTotal: number
  /** 该难度的官方排名（取自官方 types[X].points.rank） */
  rank: number | null
}

export interface PlayerDetail {
  name: string
  points: RankValue
  teamRank: RankValue
  personalRank: RankValue
  weekly: RankValue
  monthly: RankValue
  yearly: RankValue
  favoriteServer: {
    server: string
  }
  favoritePartners: Array<{
    name: string
    finishes: number
  }>
  lastFinishes: FinishRecord[]
  activity: ActivityDay[]
  hoursPlayedPast365Days: number
  mapProgress: PlayerMapProgress[]
  typeProgress: PlayerMapTypeProgress[]
  skin: {
    name: string
    colorBody?: number
    colorFeet?: number
  } | null
  fetchedAt: string
  source: 'official' | 'cache'
}

export interface MapSummary {
  name: string
  type: string
  points: number
  difficulty: number
  mapper: string
  release: number | null
  width: number
  height: number
  tiles: string[]
  thumbnail: string
}

export interface MapQuery {
  search?: string
  type?: string
  /** 难度 1-10（与 src-electron/utils/validation.ts 的 mapQuerySchema 一致）。 */
  difficulty?: number
  mapper?: string
  limit?: number
  offset?: number
  force?: boolean
}

export interface MapQueryResult {
  maps: MapSummary[]
  total: number
  updatedAt: string
  source: 'official' | 'mirror' | 'cache'
}

export interface MapDetail extends MapSummary {
  medianTime: number
  firstFinish: number
  lastFinish: number
  finishes: number
  finishers: number
  biggestTeam: number
  ranks: Array<{
    rank: number
    player: string
    time: number
    timestamp: number
    country: string
  }>
  teamRanks: Array<{
    rank: number
    players: string[]
    time: number
    timestamp: number
    country: string
  }>
  maxFinishes: Array<{
    rank: number
    player: string
    num: number
    time: number
  }>
}

export interface RankEntry {
  rank: number
  points: number
  name: string
  region: string
}

export interface RankQuery {
  type: 'points' | 'team' | 'rank' | 'yearly' | 'monthly' | 'weekly'
  region?: string
  search?: string
  limit?: number
  offset?: number
  force?: boolean
}

export interface RankQueryResult {
  entries: RankEntry[]
  total: number
  updatedAt: string
  source: 'local' | 'official' | 'cache'
}

export interface LatestFinish {
  timestamp: number
  map: string
  name: string
  visibleName: string
  time: string
  server: string
}

export interface PresenceMatch {
  name: string
  clan: string
  serverAddress: string
  serverName: string
  serverLocation: string
  map: string
  gameType: string
  score: number
  team: number
  afk: boolean
  skin: {
    name: string
    colorBody?: number
    colorFeet?: number
  } | null
}

export interface WatchedPresence {
  playerId: number
  name: string
  clan: string
  state: PresenceState
  matches: PresenceMatch[]
  lastSeenAt: string | null
  lastChangedAt: string | null
}

export interface PresenceSnapshot {
  watched: WatchedPresence[]
  self: WatchedPresence | null
  selfServer: ServerInfo | null
  updatedAt: string
  source: 'official' | 'mirror' | 'cache'
  /**
   * 本帧快照是否覆盖了全部已知服务器。
   *
   * - true：全量快照，watched 里 state = 'offline' 是可信的「真的不在」。
   * - false：分片/部分快照（分页、过滤、数据源只回一部分），此时缺失只能解释为
   *   'unknown'；前端不得把 unknown 渲染成「已离线」，也不得据此发离线提醒。
   *
   * 与 ServerQueryResult.complete 同源（由 PresenceService 从数据源透传）；
   * 旧缓存里的快照没有该字段时按 true 处理（缓存读取方负责兜底）。
   */
  complete: boolean
}

export interface HistoryEvent {
  id: number
  playerName: string
  type: 'online' | 'offline' | 'server-change' | 'rename' | 'finish' | 'rank-milestone'
  serverAddress: string
  serverName: string
  map: string
  payload: Record<string, unknown>
  createdAt: string
}

export interface HistoryQuery {
  playerName?: string
  type?: HistoryEvent['type']
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface HistoryQueryResult {
  events: HistoryEvent[]
  total: number
}

/** 聊天频道，与日志解析出的 GameEvent.chat.channel 一一对应。 */
export type ChatChannel = 'all' | 'team' | 'whisper' | 'server' | 'client'

/** 本地落库的一条聊天消息。 */
export interface ChatMessage {
  id: number
  /** 游戏本地时钟 'YYYY/MM/DD HH:MM:SS'，来自日志外壳。 */
  at: string
  /** 规范化 ISO8601，保留期清理与跨时区比较用。 */
  atIso: string
  channel: ChatChannel
  name: string
  text: string
  /** 服务器键（host:port），未知时为空串。 */
  serverKey: string
  createdAt: string
}

export interface ChatQuery {
  name?: string
  channel?: ChatChannel
  /** 起始时间，ISO8601；与 atIso 比较。 */
  from?: string
  /** 结束时间，ISO8601；与 atIso 比较。 */
  to?: string
  limit?: number
  offset?: number
}

export interface ChatQueryResult {
  messages: ChatMessage[]
  total: number
}

/** 本地聊天库的用量概览；oldest/newest 为 atIso，空库时为 null。 */

/** 日志管线运行状态（供设置页诊断显示）。 */
export interface GameLogStatus {
  /** 进程探测是否认为游戏在运行。 */
  gameRunning: boolean
  /** 已定位到的日志文件；null 表示没找到。 */
  logFile: string | null
  /** tail 是否正在跑。 */
  tailing: boolean
  /** 累计统计：处理的函数、聊天数、事件数、未识别数。 */
  stats: { lines: number; chats: number; events: number; unknown: number; lastAt: string | null }
  /** 最近一次错误信息（不抛异常，只记录）。 */
  lastError: string | null
}
export interface ChatStats {
  total: number
  oldest: string | null
  newest: string | null
}

export interface NotificationRecord {
  id: number
  type: NotificationType
  eventKey: string
  title: string
  body: string
  payload: Record<string, unknown>
  createdAt: string
  readAt: string | null
}

export interface SyncProgress {
  task: 'servers' | 'maps' | 'ranks' | 'player-index' | 'player' | 'presence'
  state: 'idle' | 'running' | 'success' | 'error'
  message: string
  current?: number
  total?: number
  updatedAt: string
}

export interface BootstrapData {
  version: string
  platform: string
  settings: AppSettings
  identityNeedsConfirmation: boolean
  configPath: string | null
  userDataPath: string
  databaseReady: boolean
}

export interface ConfigSummary {
  found: boolean
  path: string | null
  playerName: string
  clan: string
  friends: Array<{
    name: string
    clan: string
  }>
}

export interface OpenExternalRequest {
  url: string
}

export interface JoinServerRequest {
  addresses: string[]
  preferred: 'ddnet' | 'steam' | 'auto'
}

/** 自动更新状态机。 */
export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error'

/** 本机安装形态：安装版走 NSIS 静默重装，便携版覆盖自身后重启。 */
export type UpdateInstallKind = 'nsis' | 'portable' | 'unsupported'

/** 远程最新版本的可更新资源信息。 */
export interface UpdateAssetInfo {
  /** 远程版本号（已去除 v 前缀），如 "1.0.6" */
  version: string
  /** 更新说明（Release body / latest.json notes） */
  notes: string
  /** 发布时间 ISO 字符串 */
  publishedAt: string
  /** 安装包大小（字节） */
  size: number
  /** 安装包 SHA256（小写十六进制，无前缀）；未知为 null */
  sha256: string | null
  /** 对应本机形态的下载直链 */
  downloadUrl: string
  /** 更新日志/发布页链接（可选） */
  releaseUrl: string | null
}

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  installKind: UpdateInstallKind
  latest: UpdateAssetInfo | null
  /** 下载进度 0-100 */
  progress: number
  transferred: number
  total: number
  error: string | null
  /** 是否具备自动更新能力（portable / nsis 均为 true） */
  canAutoUpdate: boolean
  /** 当前 latest 是否被用户「跳过此版本」 */
  skipped: boolean
  /** 最近一次检查完成时间 ISO 字符串 */
  checkedAt: string | null
}

/**
 * 诊断包导出结果（M0-14）。
 * 全部在本机生成，不含玩家名、聊天与数据库行内容。
 * 导出失败时不抛错，改为返回 error 说明。
 */
export interface DiagnosticsBundle {
  /** 生成物路径：zip 文件或诊断目录；失败时为空字符串。 */
  path: string
  /** 生成物字节数。 */
  bytes: number
  /** 包内相对路径清单。 */
  files: string[]
  /** 失败原因；成功时为 undefined。 */
  error?: string
}

export interface DdnetxApi {
  app: {
    bootstrap: () => Promise<Result<BootstrapData>>
    getVersion: () => Promise<Result<string>>
    showNotification: (title: string, body: string) => Promise<Result<void>>
    minimize: () => Promise<Result<void>>
    maximize: () => Promise<Result<void>>
    close: () => Promise<Result<void>>
    openExternal: (request: OpenExternalRequest) => Promise<Result<void>>
    joinServer: (request: JoinServerRequest) => Promise<Result<void>>
    setStartAtLogin: (enabled: boolean) => Promise<Result<void>>
    openUserData: () => Promise<Result<string>>
  }
  settings: {
    get: () => Promise<Result<AppSettings>>
    update: (patch: Partial<AppSettings>) => Promise<Result<AppSettings>>
    selectConfigPath: () => Promise<Result<string | null>>
    getConfigSummary: () => Promise<Result<ConfigSummary>>
  }
  watchlist: {
    list: () => Promise<Result<WatchPlayer[]>>
    add: (input: WatchPlayerInput) => Promise<Result<WatchPlayer>>
    update: (id: number, patch: Partial<WatchPlayerInput>) => Promise<Result<WatchPlayer>>
    remove: (id: number) => Promise<Result<void>>
    importFromConfig: () => Promise<Result<WatchPlayer[]>>
    snapshotConfig: () => Promise<Result<WatchPlayer[]>>
  }
  data: {
    getServers: (query?: ServerQuery) => Promise<Result<ServerQueryResult>>
    searchPlayers: (query: string) => Promise<Result<PlayerSearchResult>>
    getPlayer: (name: string, force?: boolean) => Promise<Result<PlayerDetail>>
    getMaps: (query?: MapQuery) => Promise<Result<MapQueryResult>>
    getMap: (name: string, force?: boolean) => Promise<Result<MapDetail>>
    getRanks: (query: RankQuery) => Promise<Result<RankQueryResult>>
    getLatest: (force?: boolean) => Promise<Result<LatestFinish[]>>
    getSkins: () => Promise<Result<Array<{ name: string; type: string; ext: string }>>>
    getPlayerPoints: (names: string[]) => Promise<Result<PlayerPoints[]>>
    pingServers: (addresses: string[]) => Promise<Result<ServerPingResult[]>>
  }
  presence: {
    snapshot: () => Promise<Result<PresenceSnapshot>>
    refresh: () => Promise<Result<PresenceSnapshot>>
  }
  history: {
    query: (query?: HistoryQuery) => Promise<Result<HistoryQueryResult>>
    clear: () => Promise<Result<void>>
    export: (format: 'json' | 'csv') => Promise<Result<string>>
  }
  chat: {
    query: (query?: ChatQuery) => Promise<Result<ChatQueryResult>>
    /** 清空本地聊天库，返回删除行数。 */
    clear: () => Promise<Result<number>>
    stats: () => Promise<Result<ChatStats>>
  }
  gameLog: {
    status: () => Promise<Result<GameLogStatus>>
  }
  notifications: {
    list: (limit?: number) => Promise<Result<NotificationRecord[]>>
    markAllRead: () => Promise<Result<void>>
  }
  playerIndex: {
    status: () => Promise<Result<{ enabled: boolean; ready: boolean; updatedAt: string | null }>>
    sync: () => Promise<Result<void>>
    clear: () => Promise<Result<void>>
  }
  updater: {
    getState: () => Promise<Result<UpdateState>>
    check: () => Promise<Result<UpdateState>>
    download: () => Promise<Result<UpdateState>>
    install: () => Promise<Result<void>>
    skip: (version: string) => Promise<Result<void>>
    clearSkip: () => Promise<Result<UpdateState>>
  }
  diagnostics: {
    /**
     * 导出诊断包。
     * 省略 outputPath 时由主进程弹出保存对话框；路径以 .zip 结尾写单个 zip，
     * 否则写出目录（UI 侧负责「打开所在文件夹」）。
     */
    export: (outputPath?: string) => Promise<Result<DiagnosticsBundle>>
  }
  events: {
    onSyncProgress: (callback: (progress: SyncProgress) => void) => () => void
    onPresenceChanged: (callback: (snapshot: PresenceSnapshot) => void) => () => void
    onNotification: (callback: (notification: NotificationRecord) => void) => () => void
    onDeepLink: (callback: (url: string) => void) => () => void
    onRefreshRequest: (callback: () => void) => () => void
    onUpdateState: (callback: (state: UpdateState) => void) => () => void
  }
}

export const IPC = {
  appBootstrap: 'app:bootstrap',
  appGetVersion: 'app:get-version',
  appShowNotification: 'app:show-notification',
  appMinimize: 'app:minimize',
  appMaximize: 'app:maximize',
  appClose: 'app:close',
  appOpenExternal: 'app:open-external',
  appJoinServer: 'app:join-server',
  appSetStartAtLogin: 'app:set-start-at-login',
  appOpenUserData: 'app:open-user-data',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsSelectConfigPath: 'settings:select-config-path',
  settingsGetConfigSummary: 'settings:get-config-summary',
  watchlistList: 'watchlist:list',
  watchlistAdd: 'watchlist:add',
  watchlistUpdate: 'watchlist:update',
  watchlistRemove: 'watchlist:remove',
  watchlistImportConfig: 'watchlist:import-config',
  watchlistSnapshotConfig: 'watchlist:snapshot-config',
  dataGetServers: 'data:get-servers',
  dataSearchPlayers: 'data:search-players',
  dataGetPlayer: 'data:get-player',
  dataGetMaps: 'data:get-maps',
  dataGetMap: 'data:get-map',
  dataGetRanks: 'data:get-ranks',
  dataGetLatest: 'data:get-latest',
  dataGetSkins: 'data:get-skins',
  dataGetPlayerPoints: 'data:get-player-points',
  dataPingServers: 'data:ping-servers',
  presenceSnapshot: 'presence:snapshot',
  presenceRefresh: 'presence:refresh',
  historyQuery: 'history:query',
  historyClear: 'history:clear',
  historyExport: 'history:export',
  chatQuery: 'chat:query',
  chatClear: 'chat:clear',
  chatStats: 'chat:stats',
  gameLogStatus: 'game-log:status',
  notificationsList: 'notifications:list',
  notificationsMarkAllRead: 'notifications:mark-all-read',
  playerIndexStatus: 'player-index:status',
  playerIndexSync: 'player-index:sync',
  playerIndexClear: 'player-index:clear',
  updaterGetState: 'updater:get-state',
  updaterCheck: 'updater:check',
  updaterDownload: 'updater:download',
  updaterInstall: 'updater:install',
  updaterSkip: 'updater:skip',
  updaterClearSkip: 'updater:clear-skip',
  diagnosticsExport: 'diagnostics:export',
  eventSyncProgress: 'event:sync-progress',
  eventPresenceChanged: 'event:presence-changed',
  eventNotification: 'event:notification',
  eventDeepLink: 'event:deep-link',
  eventRefreshRequest: 'event:refresh-request',
  eventUpdateState: 'event:update-state'
} as const
