import type { PresenceSnapshot, PresenceState, WatchPlayer } from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { buildWatchlistRows } from '@/utils/watchlist-groups'

function player(id: number, name: string, starred = false, starGroup = ''): WatchPlayer {
  return {
    id,
    name,
    clan: '',
    category: '',
    note: '',
    enabled: true,
    starred,
    starGroup,
    source: 'manual',
    createdAt: '',
    updatedAt: ''
  }
}

interface PresenceInput {
  name: string
  state: PresenceState
  server?: string
}

function presence(entries: PresenceInput[]): PresenceSnapshot {
  return {
    watched: entries.map((entry, index) => ({
      playerId: index + 1,
      name: entry.name,
      clan: '',
      state: entry.state,
      matches:
        entry.state === 'online' && entry.server
          ? [
              {
                name: entry.name,
                clan: '',
                serverAddress: `server:${entry.server}`,
                serverName: entry.server,
                serverLocation: '',
                map: 'Test',
                gameType: 'Test',
                score: 0,
                team: 0,
                afk: false,
                skin: null
              }
            ]
          : [],
      lastSeenAt: null,
      lastChangedAt: null
    })),
    self: null,
    selfServer: null,
    updatedAt: '',
    source: 'official',
    complete: true
  }
}

describe('buildWatchlistRows', () => {
  it('orders starred online, server groups, then one offline group', () => {
    const players = [
      player(1, 'Star A', true, '队友'),
      player(2, 'Star B', true),
      player(3, 'Alpha'),
      player(4, 'Beta'),
      player(5, 'Gamma'),
      player(6, 'Delta')
    ]
    const snapshot = presence([
      { name: 'Star A', state: 'online', server: 'S1' },
      { name: 'Star B', state: 'offline' },
      { name: 'Alpha', state: 'online', server: 'S1' },
      { name: 'Beta', state: 'online', server: 'S1' },
      { name: 'Gamma', state: 'online', server: 'S1' },
      { name: 'Delta', state: 'offline' }
    ])

    const rows = buildWatchlistRows(players, snapshot, {
      offlineGroupLabel: (count) => `离线——${count}`
    })

    expect(rows.map((row) => row.kind)).toEqual([
      'group',
      'player',
      'group',
      'player',
      'player',
      'player',
      'group',
      'player',
      'player'
    ])
    expect(rows[0]).toMatchObject({ kind: 'group', tone: 'star', title: '队友', count: 1 })
    expect(rows.find((row) => row.kind === 'group' && row.tone === 'server')).toMatchObject({
      title: 'S1',
      count: 3
    })
    expect(rows.find((row) => row.kind === 'group' && row.tone === 'offline')).toMatchObject({
      title: '离线——2',
      count: 2
    })
    expect(
      rows.some((row) => row.kind === 'group' && row.tone === 'star' && row.title === '星标好友')
    ).toBe(false)
  })

  it('groups every online server with a header', () => {
    const players = [player(1, 'A'), player(2, 'B'), player(3, 'C'), player(4, 'D')]
    const snapshot = presence([
      { name: 'A', state: 'online', server: 'Large Server' },
      { name: 'B', state: 'online', server: 'Large Server' },
      { name: 'C', state: 'online', server: 'Large Server' },
      { name: 'D', state: 'online', server: 'Small Server' }
    ])

    const rows = buildWatchlistRows(players, snapshot)
    expect(rows.some((row) => row.kind === 'group' && row.title === 'Large Server')).toBe(true)
    expect(rows.some((row) => row.kind === 'group' && row.title === 'Small Server')).toBe(true)
    expect(rows.find((row) => row.kind === 'player' && row.key === 'server-player:4')).toMatchObject({
      kind: 'player',
      state: 'online',
      serverName: 'Small Server'
    })
  })

  it('treats missing presence as unknown instead of offline', () => {
    const rows = buildWatchlistRows([player(1, 'Star', true, ''), player(2, 'Plain')], null, {
      offlineGroupLabel: (count) => `离线——${count}`,
      unknownGroupLabel: (count) => `状态未知——${count}`
    })

    expect(rows.map((row) => row.kind)).toEqual(['group', 'player', 'player'])
    expect(rows[0]).toMatchObject({ kind: 'group', tone: 'unknown', title: '状态未知——2', count: 2 })
    expect(rows.every((row) => row.kind === 'group' || row.state === 'unknown')).toBe(true)
  })

  it('puts explicitly unknown players into their own group, not the offline one', () => {
    const players = [player(1, 'Known'), player(2, 'Unknown'), player(3, 'Gone')]
    const snapshot = presence([
      { name: 'Known', state: 'online', server: 'S1' },
      { name: 'Unknown', state: 'unknown' },
      { name: 'Gone', state: 'offline' }
    ])

    const rows = buildWatchlistRows(players, snapshot, {
      offlineGroupLabel: (count) => `离线——${count}`,
      unknownGroupLabel: (count) => `状态未知——${count}`
    })

    expect(rows.find((row) => row.kind === 'group' && row.tone === 'unknown')).toMatchObject({
      title: '状态未知——1',
      count: 1
    })
    expect(rows.find((row) => row.kind === 'group' && row.tone === 'offline')).toMatchObject({
      title: '离线——1',
      count: 1
    })
    expect(rows.find((row) => row.kind === 'player' && row.key === 'unknown-player:2')).toMatchObject({
      state: 'unknown'
    })
  })

  it('never reports offline when the snapshot is incomplete', () => {
    // 契约 shared/contracts.ts: complete=false 时「没看到玩家」不得判定离线。
    const players = [player(1, 'Seen'), player(2, 'Missing')]
    const snapshot: PresenceSnapshot & { complete?: boolean } = {
      ...presence([{ name: 'Seen', state: 'online', server: 'S1' }]),
      complete: false
    }

    const rows = buildWatchlistRows(players, snapshot, {
      offlineGroupLabel: (count) => `离线——${count}`,
      unknownGroupLabel: (count) => `状态未知——${count}`
    })

    expect(rows.some((row) => row.kind === 'group' && row.tone === 'offline')).toBe(false)
    expect(rows.find((row) => row.kind === 'group' && row.tone === 'unknown')).toMatchObject({
      count: 1
    })
    expect(rows.find((row) => row.kind === 'player' && row.key === 'unknown-player:2')).toMatchObject({
      state: 'unknown'
    })
  })

  it('downgrades an explicit offline state to unknown when incomplete', () => {
    const players = [player(1, 'MaybeGone')]
    const snapshot: PresenceSnapshot & { complete?: boolean } = {
      ...presence([{ name: 'MaybeGone', state: 'offline' }]),
      complete: false
    }

    const rows = buildWatchlistRows(players, snapshot, {
      unknownGroupLabel: (count) => `状态未知——${count}`
    })

    expect(rows.some((row) => row.kind === 'group' && row.tone === 'offline')).toBe(false)
    expect(rows[0]).toMatchObject({ kind: 'group', tone: 'unknown', title: '状态未知——1' })
  })

  it('gives starred online players their server, map and onlineSince', () => {
    // 星标行曾经把 serverName 写死为 ''，在线星标好友看不出在哪——回归用例。
    const rows = buildWatchlistRows(
      [player(1, 'Star A', true, '队友')],
      presence([{ name: 'Star A', state: 'online', server: 'S1' }])
    )

    const starRow = rows.find((row) => row.kind === 'player')
    expect(starRow).toMatchObject({
      kind: 'player',
      serverName: 'S1',
      mapName: 'Test',
      state: 'online'
    })
  })

  it('fills the server group subtitle with the group map name', () => {
    const rows = buildWatchlistRows(
      [player(1, 'A'), player(2, 'B')],
      presence([
        { name: 'A', state: 'online', server: 'S1' },
        { name: 'B', state: 'online', server: 'S1' }
      ])
    )

    const serverGroup = rows.find((row) => row.kind === 'group' && row.tone === 'server')
    expect(serverGroup).toMatchObject({ title: 'S1', subtitle: 'Test' })
  })

  it('carries onlineSince from lastChangedAt on player rows', () => {
    const snapshot = presence([{ name: 'A', state: 'online', server: 'S1' }])
    snapshot.watched[0]!.lastChangedAt = '2026-10-08T10:00:00.000Z'

    const rows = buildWatchlistRows([player(1, 'A')], snapshot)
    const playerRow = rows.find((row) => row.kind === 'player')
    expect(playerRow).toMatchObject({ onlineSince: '2026-10-08T10:00:00.000Z' })
  })

  it('uses the default star group label for an empty group name', () => {
    const rows = buildWatchlistRows(
      [player(1, 'Star', true, '')],
      presence([{ name: 'Star', state: 'online', server: 'S1' }])
    )
    expect(rows[0]).toMatchObject({ kind: 'group', tone: 'star', title: '星标好友' })
  })
})

