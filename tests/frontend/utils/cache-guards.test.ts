import { describe, expect, it } from 'vitest'
import {
  isAppSettings,
  isBootstrapData,
  isHistoryEventList,
  isLatestFinishList,
  isMapDetail,
  isMapQueryResult,
  isNotificationRecordList,
  isPlayerDetail,
  isPresenceSnapshot,
  isRankQueryResult,
  isServerQueryResult,
  isWatchPlayerList
} from '@/utils/cache-guards'

const settings = {
  version: 1,
  locale: 'zh-CN',
  theme: 'dark',
  identity: { playerName: 'Tester', clan: 'QA', source: 'manual' },
  watchlistMode: 'independent',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 600,
  rankRefreshSeconds: 600,
  presenceRefreshSeconds: 5,
  renameBlacklist: [{ name: 'Axiom', clan: '' }],
  minimizeToTray: true,
  startAtLogin: false,
  notifications: {
    enabled: true,
    online: true,
    offline: true,
    serverChange: true,
    milestones: true,
    finishes: true,
    quietHoursEnabled: false,
    quietHoursStart: '23:00',
    quietHoursEnd: '08:00'
  },
  fullPlayerIndexEnabled: false,
  historyRetentionDays: 30,
  chatRetentionDays: 7,
  joinPreferred: 'auto',
  autoUpdateEnabled: true
}

const server = {
  address: '1.2.3.4:8303',
  addresses: ['1.2.3.4:8303'],
  name: 'DDNet Test',
  location: 'AS:CN',
  gameType: 'DDNet',
  version: '18.0',
  map: 'Test',
  mapSha256: '',
  maxPlayers: 64,
  maxClients: 64,
  passworded: false,
  requiresLogin: false,
  playerCount: 1,
  clients: [
    { name: 'Alice', clan: '', country: 0, score: 1, isPlayer: true, afk: false, team: 0, skin: null }
  ]
}

describe('isAppSettings', () => {
  it('accepts a well-formed settings object', () => {
    expect(isAppSettings(settings)).toBe(true)
  })

  it('rejects a missing identity block', () => {
    // 升级后字段改名时，app.ts 会立刻读 settings.value.identity.playerName；
    // 形状不合法必须在读缓存时就被拦下。
    const { identity: _identity, ...withoutIdentity } = settings
    expect(isAppSettings(withoutIdentity)).toBe(false)
  })

  it('rejects wrong enum values and non-array blacklists', () => {
    expect(isAppSettings({ ...settings, theme: 'neon' })).toBe(false)
    expect(isAppSettings({ ...settings, renameBlacklist: 'Axiom' })).toBe(false)
    expect(isAppSettings({ ...settings, notifications: {} })).toBe(false)
  })

  it('rejects non-object payloads', () => {
    expect(isAppSettings(null)).toBe(false)
    expect(isAppSettings('settings')).toBe(false)
    expect(isAppSettings([])).toBe(false)
  })
})

describe('isBootstrapData', () => {
  it('accepts a well-formed bootstrap payload', () => {
    expect(
      isBootstrapData({
        version: '0.1.0',
        platform: 'win32',
        settings,
        identityNeedsConfirmation: false,
        configPath: null,
        userDataPath: 'C:/ddnetx',
        databaseReady: true
      })
    ).toBe(true)
  })

  it('rejects a bootstrap payload whose settings are corrupt', () => {
    expect(
      isBootstrapData({
        version: '0.1.0',
        platform: 'win32',
        settings: { ...settings, identity: null },
        identityNeedsConfirmation: false,
        configPath: null,
        userDataPath: 'C:/ddnetx',
        databaseReady: true
      })
    ).toBe(false)
  })
})

describe('isServerQueryResult', () => {
  const result = {
    servers: [server],
    total: 1,
    updatedAt: '2026-10-08T00:00:00.000Z',
    source: 'official',
    complete: true
  }

  it('accepts a well-formed server list', () => {
    expect(isServerQueryResult(result)).toBe(true)
  })

  it('rejects payloads without the complete flag', () => {
    // complete 决定「缺失玩家能不能判定为离线」；旧结构缓存直接丢弃更安全。
    const { complete: _complete, ...legacy } = result
    expect(isServerQueryResult(legacy)).toBe(false)
  })

  it('rejects a payload whose servers is not an array', () => {
    // data.ts 会直接读 cachedServers?.servers 当数组使用。
    expect(isServerQueryResult({ ...result, servers: {} })).toBe(false)
    expect(isServerQueryResult({ ...result, servers: [{}] })).toBe(false)
  })
})

describe('isPresenceSnapshot', () => {
  const snapshot = {
    watched: [
      {
        playerId: 1,
        name: 'Alice',
        clan: '',
        state: 'online',
        matches: [
          {
            name: 'Alice',
            clan: '',
            serverAddress: '1.2.3.4:8303',
            serverName: 'DDNet Test',
            serverLocation: 'AS:CN',
            map: 'Test',
            gameType: 'DDNet',
            score: 1,
            team: 0,
            afk: false,
            skin: null
          }
        ],
        lastSeenAt: null,
        lastChangedAt: null
      }
    ],
    self: null,
    selfServer: null,
    updatedAt: '2026-10-08T00:00:00.000Z',
    source: 'official'
  }

  it('accepts a well-formed snapshot', () => {
    expect(isPresenceSnapshot(snapshot)).toBe(true)
  })

  it('rejects an unknown presence state', () => {
    expect(
      isPresenceSnapshot({
        ...snapshot,
        watched: [{ ...snapshot.watched[0], state: 'maybe' }]
      })
    ).toBe(false)
  })
})

describe('isLatestFinishList', () => {
  it('accepts and rejects correctly', () => {
    expect(
      isLatestFinishList([
        { timestamp: 1, map: 'Test', name: 'Alice', visibleName: 'Alice', time: '1:00', server: 'S' }
      ])
    ).toBe(true)
    expect(isLatestFinishList([{ timestamp: 1 }])).toBe(false)
    expect(isLatestFinishList({})).toBe(false)
  })
})

describe('isPlayerDetail', () => {
  const detail = {
    name: 'Alice',
    points: { rank: 1, points: 10 },
    teamRank: { rank: null, points: 0 },
    personalRank: { rank: null, points: 0 },
    weekly: { rank: null, points: 0 },
    monthly: { rank: null, points: 0 },
    yearly: { rank: null, points: 0 },
    favoriteServer: { server: '' },
    favoritePartners: [],
    lastFinishes: [],
    activity: [],
    hoursPlayedPast365Days: 0,
    mapProgress: [],
    typeProgress: [],
    skin: null,
    fetchedAt: '2026-10-08T00:00:00.000Z',
    source: 'official'
  }

  it('accepts a well-formed detail payload', () => {
    expect(isPlayerDetail(detail)).toBe(true)
  })

  it('rejects a detail payload with a broken nested block', () => {
    expect(isPlayerDetail({ ...detail, points: null })).toBe(false)
    expect(isPlayerDetail({ ...detail, activity: 'nope' })).toBe(false)
  })
})

describe('isMapQueryResult / isMapDetail', () => {
  const summary = {
    name: 'Test',
    type: 'Novice',
    points: 1,
    difficulty: 1,
    mapper: 'm',
    release: null,
    width: 1,
    height: 1,
    tiles: [],
    thumbnail: ''
  }

  it('validates map list payloads', () => {
    expect(isMapQueryResult({ maps: [summary], total: 1, updatedAt: '', source: 'official' })).toBe(true)
    expect(isMapQueryResult({ maps: 'x', total: 1, updatedAt: '', source: 'official' })).toBe(false)
  })

  it('validates map detail payloads', () => {
    expect(
      isMapDetail({
        ...summary,
        medianTime: 1,
        firstFinish: 1,
        lastFinish: 1,
        finishes: 1,
        finishers: 1,
        biggestTeam: 1,
        ranks: [],
        teamRanks: [],
        maxFinishes: []
      })
    ).toBe(true)
    expect(isMapDetail({ ...summary, ranks: undefined })).toBe(false)
  })
})

describe('isRankQueryResult', () => {
  it('validates rank payloads', () => {
    expect(
      isRankQueryResult({
        entries: [{ rank: 1, points: 10, name: 'Alice', region: 'CN' }],
        total: 1,
        updatedAt: '',
        source: 'official'
      })
    ).toBe(true)
    expect(
      isRankQueryResult({ entries: [{ rank: 1 }], total: 1, updatedAt: '', source: 'official' })
    ).toBe(false)
  })
})

describe('isWatchPlayerList', () => {
  const player = {
    id: 1,
    name: 'Alice',
    clan: '',
    category: '',
    note: '',
    enabled: true,
    starred: false,
    starGroup: '',
    source: 'manual',
    createdAt: '',
    updatedAt: ''
  }

  it('validates watchlist payloads', () => {
    expect(isWatchPlayerList([player])).toBe(true)
    expect(isWatchPlayerList([{ ...player, source: 'other' }])).toBe(false)
    expect(isWatchPlayerList(null)).toBe(false)
  })
})

describe('isHistoryEventList / isNotificationRecordList', () => {
  it('validates history payloads', () => {
    expect(
      isHistoryEventList([
        {
          id: 1,
          playerName: 'Alice',
          type: 'online',
          serverAddress: 'a',
          serverName: 'b',
          map: 'c',
          payload: {},
          createdAt: ''
        }
      ])
    ).toBe(true)
    expect(isHistoryEventList([{ id: 1 }])).toBe(false)
  })

  it('validates notification payloads', () => {
    expect(
      isNotificationRecordList([
        {
          id: 1,
          type: 'presence-online',
          eventKey: 'k',
          title: 't',
          body: 'b',
          payload: {},
          createdAt: '',
          readAt: null
        }
      ])
    ).toBe(true)
    expect(isNotificationRecordList([{ id: 1 }])).toBe(false)
  })
})
