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
}

export interface WatchlistPlayerRow {
  kind: 'player'
  key: string
  player: WatchPlayer
  serverName: string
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
 * 判定为「状态未知」，绝不能渲染成「离线」。旧缓存没有该字段时按 true 处理
 * （与加入该字段之前的行为一致）。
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
   * - 快照里明确 offline → offline（后端只在 complete=true 时产出）；
   * - 其余一律 unknown —— 包括「快照里没有这个玩家」且 complete=false，
   *   以及完全没有快照的情况。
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
      rows.push({
        kind: 'player',
        key: `star-player:${player.id}`,
        player,
        serverName: '',
        nested: true,
        state: stateOf(player)
      })
    }
  }

  const ordinaryPlayers = players.filter((item) => !item.starred).sort(sortPlayers)
  const serverBuckets = new Map<string, { title: string; players: WatchPlayer[] }>()
  const playerServerNames = new Map<number, string>()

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
    playerServerNames.set(player.id, title)
    const bucket = serverBuckets.get(bucketKey) ?? { title, players: [] }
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
      tone: 'server',
      count: members.length
    })
    for (const player of members) {
      groupedPlayerIds.add(player.id)
      rows.push({
        kind: 'player',
        key: `server-player:${player.id}`,
        player,
        serverName: bucket.title,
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
    rows.push({
      kind: 'player',
      key: `player:${player.id}`,
      player,
      serverName: playerServerNames.get(player.id) ?? '',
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
        nested: true,
        state: 'offline'
      })
    }
  }

  return rows
}
