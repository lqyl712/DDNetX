import type { PresenceSnapshot, PresenceState, WatchedPresence, WatchPlayer } from '@shared/contracts'
import i18n from '@/i18n'

/**
 * 关注列表分组行的 tone。
 *
 * `unknown` 是独立分组：`PresenceState` 是三态（online / offline / unknown），
 * 契约要求 `complete = false` 时不得把「没看到玩家」判定成离线。因此三态
 * 必须映射到三个分组，而不是把 unknown 混进「离线」。
 */
export type WatchlistGroupTone = 'star' | 'server' | 'offline' | 'unknown'

export interface WatchlistGroupRow {
  kind: 'group'
  key: string
  title: string
  tone: WatchlistGroupTone
  count: number
  /** 分组副标题：服务器分组填该组的地图名，其它分组留空。 */
  subtitle?: string
}

export interface WatchlistPlayerRow {
  kind: 'player'
  key: string
  player: WatchPlayer
  serverName: string
  /** 正在游玩的地图名，未观测到为 ''。 */
  mapName: string
  /** 进入当前状态（或当前服务器）的时刻，ISO 字符串；无观测为 null。 */
  onlineSince: string | null
  nested: boolean
  state: PresenceState
}

export type WatchlistDisplayRow = WatchlistGroupRow | WatchlistPlayerRow

export interface WatchlistGroupOptions {
  defaultStarGroupLabel?: string
  minimumServerGroupSize?: number
  offlineGroupLabel?: (count: number) => string
  unknownGroupLabel?: (count: number) => string
}

function playerKey(player: WatchPlayer): string {
  return player.name.trim().toLowerCase()
}

function presenceByPlayer(presence: PresenceSnapshot | null): Map<string, WatchedPresence> {
  return new Map(
    (presence?.watched ?? []).map((item) => [item.name.trim().toLowerCase(), item])
  )
}

/**
 * 快照是否覆盖全部服务器。
 *
 * `PresenceSnapshot.complete` 为 false 时是分片/部分快照：缺失的玩家只能
 * 判定为「状态未知」，绝不能渲染成「离线」。
 *
 * ⚠️ `complete = true` **不等于可以安全判离线**。它只说明「这个列表取全了」
 * （没有分页截断、没有过滤），**不说明列表新鲜**：上游对单台服的 clients
 * 刷新周期是几十秒级，列表取全了也可能是几十秒前的旧数据，空列表更可能是
 * 过期或查询失败。实测「刚变空」的服务器里 45% 实际有人（见
 * `src/utils/player-online.ts` 的实测数据）。所以前端这里只把 complete 当作
 * 「能不能相信『没看到』」的必要条件，而不是充分条件。
 *
 * 缺字段的旧缓存**不会走到这里**：`isPresenceSnapshot` 要求 complete 必须是
 * boolean，缺字段的条目在 readCache 阶段就被丢弃了。这里的 `!== false` 只是
 * 兜住「非缓存来源传进来一个没有该字段的对象」这种边缘情况。
 */
export function isPresenceComplete(presence: PresenceSnapshot | null): boolean {
  if (!presence) {
    return false
  }
  return presence.complete !== false
}

function sortPlayers(left: WatchPlayer, right: WatchPlayer): number {
  return left.name.localeCompare(right.name, 'zh-CN')
}

export function buildWatchlistRows(
  players: WatchPlayer[],
  presence: PresenceSnapshot | null,
  options: WatchlistGroupOptions = {}
): WatchlistDisplayRow[] {
  const defaultStarGroupLabel =
    options.defaultStarGroupLabel?.trim() || i18n.global.t('watchlist.defaultStarGroup')
  const minimumServerGroupSize = Math.max(1, options.minimumServerGroupSize ?? 1)
  const offlineGroupLabel =
    options.offlineGroupLabel ?? ((count: number) => i18n.global.t('watchlist.offlineGroup', { n: count }))
  const unknownGroupLabel =
    options.unknownGroupLabel ?? ((count: number) => i18n.global.t('watchlist.unknownGroup', { n: count }))
  const rows: WatchlistDisplayRow[] = []

  const presenceLookup = presenceByPlayer(presence)
  const complete = isPresenceComplete(presence)

  /**
   * 三态判定：
   * - 快照里明确 online → online；
   * - 快照里明确 offline → offline（**前提是 complete=true**，见下）；
   * - 其余一律 unknown —— 包括「快照里没有这个玩家」且 complete=false，
   *   以及完全没有快照的情况。
   *
   * 关于后端何时产出 offline：并不要求 complete=true。只要「该玩家上次所在的
   * 那台服务器这一帧被明确观测到」（覆盖集合包含它），后端就会判 offline。
   * 注意这只是后端的判定口径，**不是「那台服一定没人」的证明**：列表取全了
   * 也不代表列表新鲜，空列表可能是过期数据或查询失败（实测「刚变空」的服务器
   * 里 45% 实际有人）。complete 只回答「整个列表取全了没有」，既不回答
   * 「这些服务器都看过了」，也不回答「这些数据是不是刚取的」。
   *
   * 前端这里仍然用 complete 作为**渲染**的闸门：分片快照下的 offline 一律降级
   * 成 unknown，因为前端拿不到后端的覆盖集合，无法自行复核那条证据。
   */
  const stateOf = (player: WatchPlayer): PresenceState => {
    const watched = presenceLookup.get(playerKey(player))
    if (watched?.state === 'online') {
      return 'online'
    }
    if (watched?.state === 'offline' && complete) {
      return 'offline'
    }
    if (watched?.state === 'offline') {
      // 契约禁止在分片快照下判定离线，显式 offline 也要降级为未知。
      return 'unknown'
    }
    return 'unknown'
  }

  const isOnline = (player: WatchPlayer): boolean => stateOf(player) === 'online'
  const isOffline = (player: WatchPlayer): boolean => stateOf(player) === 'offline'

  /**
   * 在线玩家的「在哪个服、哪张图、玩了多久」。
   *
   * 星标分组此前把 serverName 写死为 ''，导致星标好友在线时看不出他在哪——
   * 这正是「关注列表设计不合理」的具体表现之一，因此这里统一取一次，
   * 所有玩家行（星标 / 服务器分组 / 单人在线）共用同一份数据。
   */
  interface OnlineDetail {
    serverName: string
    mapName: string
    onlineSince: string | null
  }

  const onlineDetailOf = (player: WatchPlayer): OnlineDetail => {
    const watched = presenceLookup.get(playerKey(player))
    if (!watched || watched.state !== 'online') {
      return { serverName: '', mapName: '', onlineSince: null }
    }
    const match = watched.matches[0]
    return {
      serverName: match?.serverName || match?.serverAddress || '',
      mapName: match?.map ?? '',
      onlineSince: watched.lastChangedAt
    }
  }

  const starGroups = new Map<string, WatchPlayer[]>()
  for (const player of players.filter((item) => item.starred && isOnline(item))) {
    const title = player.starGroup.trim() || defaultStarGroupLabel
    const key = title.toLowerCase()
    starGroups.set(key, [...(starGroups.get(key) ?? []), player])
  }

  for (const [key, members] of [...starGroups.entries()].sort(([left], [right]) =>
    left.localeCompare(right, 'zh-CN')
  )) {
    const sortedMembers = [...members].sort(sortPlayers)
    rows.push({
      kind: 'group',
      key: `star:${key}`,
      title: sortedMembers[0]?.starGroup.trim() || defaultStarGroupLabel,
      tone: 'star',
      count: sortedMembers.length
    })
    for (const player of sortedMembers) {
      const detail = onlineDetailOf(player)
      rows.push({
        kind: 'player',
        key: `star-player:${player.id}`,
        player,
        serverName: detail.serverName,
        mapName: detail.mapName,
        onlineSince: detail.onlineSince,
        nested: true,
        state: stateOf(player)
      })
    }
  }

  const ordinaryPlayers = players.filter((item) => !item.starred).sort(sortPlayers)
  const serverBuckets = new Map<string, { title: string; mapName: string; players: WatchPlayer[] }>()

  for (const player of ordinaryPlayers) {
    const watched = presenceLookup.get(playerKey(player))
    const match = watched?.matches[0]
    if (!watched || watched.state !== 'online' || !match) {
      continue
    }
    const bucketKey = match.serverAddress || match.serverName
    if (!bucketKey) {
      continue
    }
    const title = match.serverName || match.serverAddress
    const bucket = serverBuckets.get(bucketKey) ?? { title, mapName: match.map ?? '', players: [] }
    if (!bucket.players.some((item) => item.id === player.id)) {
      bucket.players.push(player)
    }
    serverBuckets.set(bucketKey, bucket)
  }

  const groupedPlayerIds = new Set<number>()
  const serverGroups = [...serverBuckets.entries()]
    .filter(([, bucket]) => bucket.players.length >= minimumServerGroupSize)
    .sort(([, left], [, right]) => left.title.localeCompare(right.title, 'zh-CN'))

  for (const [bucketKey, bucket] of serverGroups) {
    const members = [...bucket.players].sort(sortPlayers)
    rows.push({
      kind: 'group',
      key: `server:${bucketKey}`,
      title: bucket.title,
      subtitle: bucket.mapName || undefined,
      tone: 'server',
      count: members.length
    })
    for (const player of members) {
      groupedPlayerIds.add(player.id)
      const detail = onlineDetailOf(player)
      rows.push({
        kind: 'player',
        key: `server-player:${player.id}`,
        player,
        serverName: detail.serverName || bucket.title,
        mapName: detail.mapName || bucket.mapName,
        onlineSince: detail.onlineSince,
        nested: true,
        state: stateOf(player)
      })
    }
  }

  for (const player of ordinaryPlayers) {
    if (groupedPlayerIds.has(player.id)) {
      continue
    }
    if (!isOnline(player)) {
      continue
    }
    const detail = onlineDetailOf(player)
    rows.push({
      kind: 'player',
      key: `player:${player.id}`,
      player,
      serverName: detail.serverName,
      mapName: detail.mapName,
      onlineSince: detail.onlineSince,
      nested: false,
      state: stateOf(player)
    })
  }

  // 三态拆成两组：未知与离线必须分开，否则 complete=false 时会把「没观测到」
  // 说成「离线」——这正是契约 shared/contracts.ts 明令禁止的判定。
  const unknownPlayers = players.filter((player) => stateOf(player) === 'unknown').sort(sortPlayers)
  if (unknownPlayers.length > 0) {
    rows.push({
      kind: 'group',
      key: 'unknown',
      title: unknownGroupLabel(unknownPlayers.length),
      tone: 'unknown',
      count: unknownPlayers.length
    })
    for (const player of unknownPlayers) {
      rows.push({
        kind: 'player',
        key: `unknown-player:${player.id}`,
        player,
        serverName: '',
        mapName: '',
        onlineSince: null,
        nested: true,
        state: 'unknown'
      })
    }
  }

  const offlinePlayers = players.filter((player) => isOffline(player)).sort(sortPlayers)
  if (offlinePlayers.length > 0) {
    rows.push({
      kind: 'group',
      key: 'offline',
      title: offlineGroupLabel(offlinePlayers.length),
      tone: 'offline',
      count: offlinePlayers.length
    })
    for (const player of offlinePlayers) {
      rows.push({
        kind: 'player',
        key: `offline-player:${player.id}`,
        player,
        serverName: '',
        mapName: '',
        onlineSince: null,
        nested: true,
        state: 'offline'
      })
    }
  }

  return rows
}
