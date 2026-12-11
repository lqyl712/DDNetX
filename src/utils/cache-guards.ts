import type {
  AppSettings,
  BootstrapData,
  HistoryEvent,
  LatestFinish,
  MapDetail,
  MapQueryResult,
  NotificationRecord,
  PlayerDetail,
  PresenceSnapshot,
  RankQueryResult,
  ServerInfo,
  ServerQueryResult,
  WatchPlayer
} from '@shared/contracts'

/**
 * 缓存载荷形状守卫。
 *
 * localStorage 里的缓存跨版本存活，也可能被外部工具写坏。只校验
 * `value` / `savedAt` 存在是不够的：升级后字段改名、被写成别的类型，
 * 都会让消费方（例如 `settings.value?.identity.playerName`）在渲染首帧
 * 直接抛错，表现为整页白屏。这里对每一类载荷做结构校验，校验失败即
 * 视为缓存无效并清除，让调用方走正常的空值分支。
 */

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 非负有限数：计数类字段（如 reportedCount）用它，负数说明缓存已被写坏。 */
function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

function isArrayOf<T>(value: unknown, guard: (item: unknown) => boolean): value is T[] {
  return Array.isArray(value) && value.every(guard)
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

const DATA_SOURCES = ['official', 'mirror', 'cache'] as const
const PLAYER_DETAIL_SOURCES = ['official', 'cache'] as const
const RANK_SOURCES = ['local', 'official', 'cache'] as const
const PRESENCE_STATES = ['online', 'offline', 'unknown'] as const

export function isPlayerIdentity(value: unknown): value is AppSettings['identity'] {
  return isRecord(value) && isString(value.playerName) && isString(value.clan) && isOneOf(value.source, ['config', 'manual'])
}

export function isNotificationSettings(value: unknown): value is AppSettings['notifications'] {
  if (!isRecord(value)) {
    return false
  }
  const booleans = [
    'enabled',
    'online',
    'offline',
    'serverChange',
    'milestones',
    'finishes',
    'quietHoursEnabled'
  ]
  return (
    booleans.every((key) => isBoolean(value[key])) &&
    isString(value.quietHoursStart) &&
    isString(value.quietHoursEnd)
  )
}

export function isRenameBlacklist(value: unknown): value is AppSettings['renameBlacklist'] {
  return isArrayOf(value, (entry) => isRecord(entry) && isString(entry.name) && isString(entry.clan))
}

export function isAppSettings(value: unknown): value is AppSettings {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.version) &&
    isOneOf(value.locale, ['zh-CN']) &&
    isOneOf(value.theme, ['light', 'dark', 'system']) &&
    isPlayerIdentity(value.identity) &&
    isOneOf(value.watchlistMode, ['independent', 'config']) &&
    isOneOf(value.dataSourceMode, ['auto', 'official', 'mirror', 'offline']) &&
    isFiniteNumber(value.serverRefreshSeconds) &&
    isFiniteNumber(value.playerRefreshSeconds) &&
    isFiniteNumber(value.mapRefreshSeconds) &&
    isFiniteNumber(value.rankRefreshSeconds) &&
    isFiniteNumber(value.presenceRefreshSeconds) &&
    isRenameBlacklist(value.renameBlacklist) &&
    isBoolean(value.minimizeToTray) &&
    isBoolean(value.startAtLogin) &&
    isNotificationSettings(value.notifications) &&
    isBoolean(value.fullPlayerIndexEnabled) &&
    isFiniteNumber(value.historyRetentionDays) &&
    isFiniteNumber(value.chatRetentionDays) &&
    isOneOf(value.joinPreferred, ['ddnet', 'steam', 'auto']) &&
    isBoolean(value.autoUpdateEnabled)
  )
}

export function isBootstrapData(value: unknown): value is BootstrapData {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.version) &&
    isString(value.platform) &&
    isAppSettings(value.settings) &&
    isBoolean(value.identityNeedsConfirmation) &&
    (value.configPath === null || isString(value.configPath)) &&
    isString(value.userDataPath) &&
    isBoolean(value.databaseReady)
  )
}

export function isServerClient(value: unknown): value is ServerInfo['clients'][number] {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.name) &&
    isString(value.clan) &&
    isFiniteNumber(value.country) &&
    isFiniteNumber(value.score) &&
    isBoolean(value.isPlayer) &&
    isBoolean(value.afk) &&
    isFiniteNumber(value.team)
  )
}

export function isServerInfo(value: unknown): value is ServerInfo {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.address) &&
    isArrayOf(value.addresses, isString) &&
    isString(value.name) &&
    isString(value.location) &&
    isString(value.gameType) &&
    isString(value.version) &&
    isString(value.map) &&
    isString(value.mapSha256) &&
    isFiniteNumber(value.maxPlayers) &&
    isFiniteNumber(value.maxClients) &&
    isBoolean(value.passworded) &&
    isBoolean(value.requiresLogin) &&
    isFiniteNumber(value.playerCount) &&
    isArrayOf(value.clients, isServerClient)
  )
}

export function isServerQueryResult(value: unknown): value is ServerQueryResult {
  if (!isRecord(value)) {
    return false
  }
  return (
    isArrayOf(value.servers, isServerInfo) &&
    isFiniteNumber(value.total) &&
    isString(value.updatedAt) &&
    isOneOf(value.source, DATA_SOURCES) &&
    // complete 决定「缺失的玩家能不能判定为离线」。缓存里缺这个字段说明是
    // 旧结构，直接丢弃比猜测更安全（缓存可重建）。
    isBoolean(value.complete) &&
    // reportedKeys / reportedCount 是判定「哪些服务器的玩家列表这一帧可信」的
    // 唯一依据，契约里是必填。旧缓存没有它们时守卫必须返回 false（丢弃缓存，
    // 缓存可重建），而不是放行一个结构不完整的对象让下游去猜。
    isArrayOf(value.reportedKeys, isString) &&
    isNonNegativeNumber(value.reportedCount)
  )
}

function isPresenceMatch(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.name) &&
    isString(value.clan) &&
    isString(value.serverAddress) &&
    isString(value.serverName) &&
    isString(value.serverLocation) &&
    isString(value.map) &&
    isString(value.gameType) &&
    isFiniteNumber(value.score) &&
    isFiniteNumber(value.team) &&
    isBoolean(value.afk)
  )
}

function isWatchedPresence(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.playerId) &&
    isString(value.name) &&
    isString(value.clan) &&
    isOneOf(value.state, PRESENCE_STATES) &&
    isArrayOf(value.matches, isPresenceMatch) &&
    (value.lastSeenAt === null || isString(value.lastSeenAt))
  )
}

export function isPresenceSnapshot(value: unknown): value is PresenceSnapshot {
  if (!isRecord(value)) {
    return false
  }
  return (
    isArrayOf(value.watched, isWatchedPresence) &&
    (value.self === null || isWatchedPresence(value.self)) &&
    (value.selfServer === null || isServerInfo(value.selfServer)) &&
    isString(value.updatedAt) &&
    isOneOf(value.source, DATA_SOURCES) &&
    // complete 必须是 boolean，缺省即判不合格（丢弃缓存）。
    //
    // 这里**不能**沿用「缺省按 true 兜底」的旧口径：complete = true 的含义是
    // 「本帧覆盖全部已知服务器，没看到就可以判离线」。而旧缓存里的那些
    // offline 恰恰是在 complete 语义还是恒真时写下的，把它们当成可信，
    // 等于让本轮修掉的假离线从缓存里复活。缓存可重建，丢弃比猜测安全。
    isBoolean(value.complete)
  )
}

/**
 * 把缺少 `complete` 的快照补齐为 `true`。
 *
 * ⚠️ 注意：**不再用于读取旧缓存**。`isPresenceSnapshot` 现在要求 `complete`
 * 必须是 boolean，缺字段的旧缓存会被直接丢弃，根本走不到这里。
 *
 * 保留它只是为了「读取旧缓存之外」的兼容场景——例如上游某个非缓存来源
 * （旧版主进程、外部导入的 JSON、测试夹具）传来一个没有该字段的对象。
 * 契约（shared/contracts.ts PresenceSnapshot.complete）仍然要求消费方兜底。
 */
export function normalizePresenceSnapshot(snapshot: PresenceSnapshot): PresenceSnapshot {
  if (typeof snapshot.complete === 'boolean') {
    return snapshot
  }
  return { ...snapshot, complete: true }
}

export function isLatestFinish(value: unknown): value is LatestFinish {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.timestamp) &&
    isString(value.map) &&
    isString(value.name) &&
    isString(value.visibleName) &&
    isString(value.time) &&
    isString(value.server)
  )
}

export function isLatestFinishList(value: unknown): value is LatestFinish[] {
  return isArrayOf(value, isLatestFinish)
}

function isRankValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.rank === null || isFiniteNumber(value.rank)) &&
    isFiniteNumber(value.points)
  )
}

export function isPlayerDetail(value: unknown): value is PlayerDetail {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.name) &&
    isRankValue(value.points) &&
    isRankValue(value.teamRank) &&
    isRankValue(value.personalRank) &&
    isRankValue(value.weekly) &&
    isRankValue(value.monthly) &&
    isRankValue(value.yearly) &&
    isRecord(value.favoriteServer) &&
    isArrayOf(value.favoritePartners, (partner) => isRecord(partner) && isString(partner.name)) &&
    isArrayOf(value.lastFinishes, (finish) => isRecord(finish) && isString(finish.map)) &&
    isArrayOf(value.activity, (day) => isRecord(day) && isString(day.date)) &&
    isFiniteNumber(value.hoursPlayedPast365Days) &&
    isArrayOf(value.mapProgress, (entry) => isRecord(entry) && isString(entry.name)) &&
    isArrayOf(value.typeProgress, (entry) => isRecord(entry) && isString(entry.type)) &&
    isString(value.fetchedAt) &&
    isOneOf(value.source, PLAYER_DETAIL_SOURCES)
  )
}

function isMapSummary(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.name) &&
    isString(value.type) &&
    isFiniteNumber(value.points) &&
    isFiniteNumber(value.difficulty) &&
    isString(value.mapper) &&
    isArrayOf(value.tiles, isString)
  )
}

export function isMapQueryResult(value: unknown): value is MapQueryResult {
  if (!isRecord(value)) {
    return false
  }
  return (
    isArrayOf(value.maps, isMapSummary) &&
    isFiniteNumber(value.total) &&
    isString(value.updatedAt) &&
    isOneOf(value.source, DATA_SOURCES)
  )
}

export function isMapDetail(value: unknown): value is MapDetail {
  if (!isMapSummary(value)) {
    return false
  }
  const detail = value as UnknownRecord
  return (
    isFiniteNumber(detail.medianTime) &&
    isFiniteNumber(detail.firstFinish) &&
    isFiniteNumber(detail.lastFinish) &&
    isFiniteNumber(detail.finishes) &&
    isFiniteNumber(detail.finishers) &&
    isArrayOf(detail.ranks, (entry) => isRecord(entry) && isString(entry.player)) &&
    isArrayOf(detail.teamRanks, (entry) => isRecord(entry) && Array.isArray(entry.players)) &&
    isArrayOf(detail.maxFinishes, (entry) => isRecord(entry) && isString(entry.player))
  )
}

export function isRankQueryResult(value: unknown): value is RankQueryResult {
  if (!isRecord(value)) {
    return false
  }
  return (
    isArrayOf(
      value.entries,
      (entry) => isRecord(entry) && isFiniteNumber(entry.rank) && isString(entry.name) && isFiniteNumber(entry.points)
    ) &&
    isFiniteNumber(value.total) &&
    isString(value.updatedAt) &&
    isOneOf(value.source, RANK_SOURCES)
  )
}

export function isWatchPlayer(value: unknown): value is WatchPlayer {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.id) &&
    isString(value.name) &&
    isString(value.clan) &&
    isString(value.category) &&
    isString(value.note) &&
    isBoolean(value.enabled) &&
    isBoolean(value.starred) &&
    isString(value.starGroup) &&
    isOneOf(value.source, ['config', 'manual']) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  )
}

export function isWatchPlayerList(value: unknown): value is WatchPlayer[] {
  return isArrayOf(value, isWatchPlayer)
}

export function isHistoryEvent(value: unknown): value is HistoryEvent {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.id) &&
    isString(value.playerName) &&
    isOneOf(value.type, ['online', 'offline', 'server-change', 'rename', 'finish', 'rank-milestone']) &&
    isString(value.serverAddress) &&
    isString(value.serverName) &&
    isString(value.map) &&
    isRecord(value.payload) &&
    isString(value.createdAt)
  )
}

export function isHistoryEventList(value: unknown): value is HistoryEvent[] {
  return isArrayOf(value, isHistoryEvent)
}

export function isNotificationRecord(value: unknown): value is NotificationRecord {
  if (!isRecord(value)) {
    return false
  }
  return (
    isFiniteNumber(value.id) &&
    isString(value.type) &&
    isString(value.eventKey) &&
    isString(value.title) &&
    isString(value.body) &&
    isRecord(value.payload) &&
    isString(value.createdAt) &&
    (value.readAt === null || isString(value.readAt))
  )
}

export function isNotificationRecordList(value: unknown): value is NotificationRecord[] {
  return isArrayOf(value, isNotificationRecord)
}
