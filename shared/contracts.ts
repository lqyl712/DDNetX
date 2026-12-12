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
  /**
   * 本帧数据源**是否返回了 clients 数组**（无论是否为空）。
   *
   * 「clients: []」与「clients 字段缺失」在**结构上**是两件事：
   *   - true  → 数据源返回了这个数组（内容可能为空，见下方警告）；
   *   - false → 数据源没给出该服玩家列表，连数组都没有。
   * 旧实现用 `Array.isArray(info.clients) ? … : []` 把两者都压成空数组，
   * 信息在映射层就丢了，上层只能靠猜。
   *
   * ── 关键限制：字段存在 ≠ 内容新鲜 ────────────────────────────────
   *
   * 这个布尔值只证明「数据源返回了这个数组」，**不证明数组是新鲜的**，
   * 更不证明「空数组 = 这台服没人」。空数组是**不可证伪**的：可能是真没人，
   * 也可能是过期数据，或 master 查询该服失败。
   *
   * 对照实验（2026-12-11，master1，2 秒轮询 20 轮）直接证伪了「空 = 没人」：
   *   - 转移组（上一轮非空、这一轮变空）：31 台有响应，**14 台实际有人（45.2%）**；
   *   - 对照组（连续两轮都为空）：28 台有响应，**1 台有人（3.6%）**；
   * 12.5 倍差异说明「刚变空」的空列表至少一半是过期数据或查询失败。
   * 补充观测（45 轮 × 4 秒，1440 台）：202 台出现过空列表，空窗 P90 = 116 秒、
   * 最长 164 秒；60 台「变空」的服务器里 130 秒内 26 台恢复，恢复延迟中位数
   * 21.9 秒、最大 141.5 秒，其中 10 台恢复后玩家名单与掉线前**完全一致**。
   *
   * 因此：**任何基于「clients 数组为空」推断离线的地方都是不可靠的**，
   * 包括 complete=true 的快照。真正的离线判据必须叠加「该服务器的列表在本轮
   * 之前一段时间内没有出现过空窗」（当前未实现，见 ADR-0001）。
   *
   * ── 实测结论（2026-12-11） ────────────────────────────────────────
   *
   * **当前官方数据源上该字段恒为 true。** 1433 台服务器的 `info.clients` 全部存在：
   * 290 台非空、1143 台是空数组，**没有一台缺这个字段**。
   * 所以它的价值是**判别能力储备**（面向未来缺字段的数据源 / 第三方镜像 / 0.7 服务器，
   * 以及在映射层不再丢失「缺失 vs 空」这一区分），不是当前的修复手段。
   */
  clientsReported: boolean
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
   * **分页完整性**：本次返回是否「无过滤 + 从头取 + 未截断」。
   *
   * 注意这个名字有历史包袱，它**不**代表「数据源真的覆盖了这些服务器」：
   *   - 它由 limit/offset/过滤条件推导，与 `info.clients` 有没有返回无关；
   *   - Presence 调用时传 `limit: 100_000`，总数恒小于 limit，于是它曾经是**恒真**的，
   *     等于把「这一帧没看见某个玩家」直接判成「玩家离线」——这正是假离线 bug 的病根。
   *
   * 因此 complete 只回答「我有没有把整个列表取回来」，回答不了「能不能判离线」。
   * 注意：**换成 {@link reportedKeys} 也不够**——字段存在只证明数据源返回了数组，
   * 不证明数组新鲜（空数组可能是过期数据或查询失败，实测「刚变空」的服务器里
   * 45.2% 实际有人）。真正可判离线的判据见 PresenceSnapshot.complete 的说明。
   */
  complete: boolean
  /** complete=false 时，本次实际覆盖的服务器 key（host:port）；保持旧语义，勿改。 */
  coveredKeys?: string[]
  /**
   * 本帧**真正返回了 clients 数组**（字段存在，非缺失）的服务器键（host:port 规范化）。
   *
   * ⚠️ 它**不是**「可信玩家列表」的白名单，别这样用：
   * 字段存在只证明「数据源返回了这个数组」，**不证明数组新鲜**。
   * 一个在 reportedKeys 里的服务器，其空 clients 仍可能是过期数据或查询失败
   * （对照实验：上一轮非空、这一轮变空的服务器里，45.2% 实际有人）。
   * 因此「在 reportedKeys 里 + clients 为空」**不足以**判离线。
   * 始终返回（不只在 complete=false 时）；空数组表示本帧一台服务器的 clients 都没拿到。
   *
   * ── 实测结论（2026-12-11，真实 master1.ddnet.org 数据） ──────────────
   *
   * **当前官方数据源上它过滤不掉任何一台服务器**：1433 台全部带 `info.clients`，
   * 于是 reportedCount === 服务器总数，与「非空 clients 的 290 台」无关 ——
   * 空数组同样是「已报告」，照样计入。所以 presence 里 complete 仍然恒为 true，
   * 本字段**没有**改变任何现行判定（实测 refresh 四次：reportedServers=1435、
   * unknownCount=148、offline=0）。
   *
   * 它保留下来是为了：① 未来缺字段的数据源 / 镜像 / 0.7 服务器出现时能立刻识别；
   * ② 契约层不再丢失「缺失 vs 空」的区分。**不要把它当成当前假离线的修复**，
   * 也不要把它当成「新鲜度」的判据。
   */
  reportedKeys: string[]
  /**
   * clients 列表可信的服务器数量，即 {@link reportedKeys}.length。
   *
   * 注意这是**全量排序后**的计数，与分页无关，所以可能大于本页服务器数，
   * 甚至在缓存命中 + 分页重复时略大于服务器总数（实测出现过 1435 > 1433）。
   * 当前官方数据源上它恒等于服务器总数 —— 只有「小于总数」才说明数据源缺字段。
   */
  reportedCount: number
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
   * **本帧的缺失能否被解释成「真的不在」**——注意这是「允许」而非「保证」。
   *
   * 与 {@link ServerQueryResult.complete} 同源，但**不是同一个表达式**：
   * ServerQueryResult.complete 只回答分页完整性；PresenceService 会再叠加
   * 「数据源确实报告过 clients」（reportedCount > 0）才把它置为 true。
   * 也就是说这里的 complete = 「分页完整」且「clients 覆盖非空」，缺一即 false。
   *
   * ⚠️ **complete=true 不等于「可以判离线」——这是最容易误读的一点。**
   *
   * 它只说明「列表取全了，且数据源返回过 clients 数组」，**不说明这些 clients 是新鲜的**。
   * 对照实验（2026-12-11，master1）：对「上一轮非空、这一轮变空」的服务器 UDP 直查，
   * 31 台有响应中 **14 台实际有人（45.2%）**；而「连续两轮都为空」的对照组只有 3.6%。
   * 补充观测（45 轮 × 4 秒，1440 台）：空窗 P90 = 116 秒、最长 164 秒；
   * 恢复延迟中位数 21.9 秒、最大 141.5 秒，其中 10 台恢复后玩家名单与掉线前完全一致。
   * 也就是说：即便 complete=true，凭「空 clients」判离线**照样会假离线**。
   *
   * 真正的离线判据必须再叠加一条：**该服务器的列表在本轮之前一段时间内没有出现过空窗**。
   * 这条当前**未实现**（见 ADR-0001）；在它落地之前，complete=true 只是必要条件，不是充分条件。
   *
   * - true：watched 里 state = 'offline' 表示「按当前判据认为不在」，但仍受上述限制。
   * - false：缺失只能解释为 'unknown'；前端不得把 unknown 渲染成「已离线」，
   *   也不得据此发离线提醒。
   *
   * ── 缺字段一律判不合格（丢弃缓存），**不再**「按 true 兜底」 ──────────
   *
   * 旧版本这里写着「旧缓存里的快照没有该字段时按 true 处理」。那条口径现在是**错的**，
   * 而且方向危险：complete=true 的含义是「可以据此判离线」，而旧缓存里那些 offline
   * 恰恰是在该字段还是**恒真表达式**（由分页参数推导、presence 传 limit: 100_000）
   * 时写下的。把缺字段的旧快照当成 true，等于让本轮修掉的假离线从缓存里复活。
   *
   * 现在的规则：`isPresenceSnapshot` 要求 complete 必须是 boolean，缺字段直接判不合格、
   * 整份缓存丢弃（缓存可重建，丢弃比猜测安全）；`normalizePresenceSnapshot` 已不在
   * 缓存读取路径上。任何消费方都不得再自行「缺省按 true」兜底。
   */
  complete: boolean
  /**
   * 本帧真实报告了 clients 的服务器数量（= ServerQueryResult.reportedCount）。
   *
   * ── 实测结论（2026-12-11，真实 master1.ddnet.org 数据） ──────────────
   *
   * **当前官方数据源上这个值等于服务器总数（实测 1435），没有诊断价值。**
   * 它只有在「明显小于服务器总数」时才说明数据源缺字段、覆盖不足。
   *
   * ⚠️ 反过来**不成立**：reportedServers 等于总数**不**说明「覆盖完整、所以 unknown/offline
   * 一定可信」。字段存在只证明数据源返回了数组，不证明数组新鲜——
   * 实测「刚变空」的服务器里 45.2% 实际有人（见 clientsReported 的对照实验）。
   * 也就是说 reportedServers 大 **不能** 用来给 offline 判定背书。
   * 可选以兼容旧缓存。
   */
  reportedServers?: number
  /** 本帧被判为 unknown 的关注玩家数；用于判断覆盖不足的影响面。可选以兼容旧缓存。 */
  unknownCount?: number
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
  /**
   * 累计统计：处理的函数、聊天数、事件数、未识别数。
   *
   * joins / leaves / finishes 是本轮新增的**可选**计数（进服 / 离服 / 完成）：
   * 它们既用于诊断「日志格式变了导致 join 全落 unknown」，
   * 也对应已落库的 history 事件条数。可选是为了不破坏既有的旧形状夹具。
   */
  stats: {
    lines: number
    chats: number
    events: number
    unknown: number
    lastAt: string | null
    joins?: number
    leaves?: number
    finishes?: number
  }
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
    /**
     * 按地址（host:port）查单台服务器；找不到返回 null。
     *
     * **不发起新的网络请求**：复用 getServers 的缓存，查不到就是查不到。
     * 缓存尚未就绪（应用刚启动、还没拉过列表）时也返回 null，不抛错 ——
     * 调用方（服务器详情页）据此显示「暂无该服务器信息」而不是崩溃。
     */
    getServer: (address: string) => Promise<Result<ServerInfo | null>>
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
  dataGetServer: 'data:get-server',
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
