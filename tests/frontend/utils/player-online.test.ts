import type {
  PresenceMatch,
  PresenceSnapshot,
  ServerInfo,
  WatchedPresence
} from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { resolvePlayerOnline } from '@/utils/player-online'

function match(name: string, server: string, map = 'Test'): PresenceMatch {
  return {
    name,
    clan: '',
    serverAddress: `server:${server}`,
    serverName: server,
    serverLocation: 'GER',
    map,
    gameType: 'DDNet',
    score: 10,
    team: 0,
    afk: false,
    skin: { name: 'default' }
  }
}

function watched(
  name: string,
  state: WatchedPresence['state'],
  matches: PresenceMatch[] = [],
  lastChangedAt: string | null = null
): WatchedPresence {
  return {
    playerId: 1,
    name,
    clan: '',
    state,
    matches,
    lastSeenAt: null,
    lastChangedAt
  }
}

function snapshot(entries: WatchedPresence[], complete = true): PresenceSnapshot {
  return {
    watched: entries,
    self: null,
    selfServer: null,
    updatedAt: '2026-10-08T00:00:00.000Z',
    source: 'official',
    complete
  }
}

function server(name: string, map: string, clientNames: string[]): ServerInfo {
  return {
    address: `server:${name}`,
    addresses: [`server:${name}`],
    name,
    location: 'GER',
    gameType: 'DDNet',
    version: '1.0',
    map,
    mapSha256: '',
    maxPlayers: 64,
    maxClients: 64,
    passworded: false,
    requiresLogin: false,
    playerCount: clientNames.length,
    clientsReported: true,
    clients: clientNames.map((clientName) => ({
      name: clientName,
      clan: '',
      country: 0,
      score: 42,
      isPlayer: true,
      afk: false,
      team: 0,
      skin: { name: 'default' }
    }))
  }
}

describe('resolvePlayerOnline', () => {
  it('reports online with the matched presence when the watched entry is online', () => {
    const info = resolvePlayerOnline(
      'Alice',
      snapshot([watched('Alice', 'online', [match('Alice', 'DDNet GER', 'Kobra')])]),
      []
    )

    expect(info.state).toBe('online')
    expect(info.source).toBe('presence')
    expect(info.match?.serverName).toBe('DDNet GER')
    expect(info.match?.map).toBe('Kobra')
  })

  it('reports offline only when the snapshot is complete', () => {
    const info = resolvePlayerOnline('Alice', snapshot([watched('Alice', 'offline')]), [])
    expect(info.state).toBe('offline')
    expect(info.match).toBeNull()
  })

  it('downgrades an offline verdict to unknown when the snapshot is incomplete', () => {
    // 关键回归：complete=false 时「没观测到」不等于离线。
    const info = resolvePlayerOnline(
      'Alice',
      snapshot([watched('Alice', 'offline')], false),
      []
    )
    expect(info.state).toBe('unknown')
    expect(info.match).toBeNull()
  })

  it('falls back to the server list when the player is not watched', () => {
    const info = resolvePlayerOnline('Bob', snapshot([], false), [
      server('DDNet GER', 'Kobra', ['Alice', 'Bob'])
    ])

    expect(info.state).toBe('online')
    expect(info.source).toBe('servers')
    expect(info.match?.serverAddress).toBe('server:DDNet GER')
    expect(info.match?.map).toBe('Kobra')
    expect(info.match?.score).toBe(42)
  })

  it('never reports offline when nothing observed the player', () => {
    const info = resolvePlayerOnline('Ghost', snapshot([], false), [])
    expect(info.state).toBe('unknown')
    expect(info.source).toBe('none')
    expect(info.match).toBeNull()
  })

  it('treats an empty name as unknown', () => {
    const info = resolvePlayerOnline(
      '   ',
      snapshot([watched('Alice', 'online', [match('Alice', 'S')])]),
      []
    )
    expect(info.state).toBe('unknown')
    expect(info.match).toBeNull()
    expect(info.source).toBe('none')
  })

  it('matches names case-insensitively and trims whitespace', () => {
    const info = resolvePlayerOnline(
      '  alice ',
      snapshot([watched('ALICE', 'online', [match('ALICE', 'DDNet GER')])]),
      []
    )
    expect(info.state).toBe('online')
    expect(info.source).toBe('presence')
  })

  it('returns unknown when there is no presence snapshot at all', () => {
    const info = resolvePlayerOnline('Alice', null, [])
    expect(info.state).toBe('unknown')
    expect(info.source).toBe('none')
  })
})
