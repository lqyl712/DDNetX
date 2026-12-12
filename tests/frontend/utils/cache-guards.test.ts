import { beforeEach, describe, expect, it } from 'vitest'
import { CACHE_SCHEMA_VERSION, readCache } from '@/utils/cache'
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
    complete: true,
    // reportedKeys / reportedCount 是契约必填（判定「哪些服的玩家列表这一帧可信」），
    // 夹具必须带上，否则「合格对象」用例会被新校验判 false。
    reportedKeys: ['1.1.1.1:8303'],
    reportedCount: 1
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

  it('rejects a payload without the coverage fields', () => {
    // reportedKeys / reportedCount 是判定「哪些服的玩家列表这一帧可信」的唯一依据，
    // 契约必填。旧缓存缺它们时守卫必须丢弃缓存，而不是放行半成品让下游去猜。
    const { reportedKeys: _keys, ...withoutKeys } = result
    expect(isServerQueryResult(withoutKeys)).toBe(false)

    const { reportedCount: _count, ...withoutCount } = result
    expect(isServerQueryResult(withoutCount)).toBe(false)
  })

  it('rejects coverage fields of the wrong shape', () => {
    expect(isServerQueryResult({ ...result, reportedKeys: '1.1.1.1:8303' })).toBe(false)
    expect(isServerQueryResult({ ...result, reportedKeys: [1, 2] })).toBe(false)
    expect(isServerQueryResult({ ...result, reportedCount: '1' })).toBe(false)
    // 负数计数说明缓存已被写坏。
    expect(isServerQueryResult({ ...result, reportedCount: -1 })).toBe(false)
    expect(isServerQueryResult({ ...result, reportedCount: Number.NaN })).toBe(false)
    expect(isServerQueryResult({ ...result, reportedCount: Number.POSITIVE_INFINITY })).toBe(false)
  })

  it('accepts an empty reportedKeys array with a zero count', () => {
    // 「本帧完全没有可信的 clients」是合法状态，不能当成结构损坏。
    expect(isServerQueryResult({ ...result, reportedKeys: [], reportedCount: 0 })).toBe(true)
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
    source: 'official',
    // complete 已收紧为必填 boolean，夹具必须带上。
    complete: true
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

  it('rejects a snapshot without the complete flag', () => {
    // 收紧后的预期：曾经允许缺省（由 normalizePresenceSnapshot 兜底成 true），
    // 但 true 的含义是「可以据此判离线」——旧缓存里的 offline 正是在 complete
    // 恒真时写下的，兜底成 true 等于让假离线从缓存里复活。缓存可重建，直接丢弃。
    const { complete: _complete, ...legacy } = snapshot
    expect(isPresenceSnapshot(legacy)).toBe(false)
  })

  it('rejects a non-boolean complete flag', () => {
    expect(isPresenceSnapshot({ ...snapshot, complete: 'true' })).toBe(false)
    expect(isPresenceSnapshot({ ...snapshot, complete: 1 })).toBe(false)
    expect(isPresenceSnapshot({ ...snapshot, complete: null })).toBe(false)
  })

  it('accepts complete = false (a sharded snapshot is a valid shape)', () => {
    // complete=false 是合法载荷，只是不能据此判离线——形状本身没问题。
    expect(isPresenceSnapshot({ ...snapshot, complete: false })).toBe(true)
  })

  describe('readCache 集成：旧快照被丢弃而不是被兜底', () => {
    const STORAGE_KEY = 'ddnetx:web-cache:presence'

    beforeEach(() => {
      window.localStorage.clear()
    })

    it('returns null for a legacy snapshot without complete, without throwing', () => {
      const { complete: _complete, ...legacy } = snapshot
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: CACHE_SCHEMA_VERSION, value: legacy, savedAt: Date.now() })
      )

      // 关键：不抛异常，且返回 null（丢弃），不是「兜底成 complete=true 后返回对象」。
      expect(() => readCache('presence', isPresenceSnapshot)).not.toThrow()
      expect(readCache('presence', isPresenceSnapshot)).toBeNull()
      // 被拒绝的条目已被清除，不会每次启动重复校验。
      expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
    })

    it('still returns a snapshot that carries complete', () => {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: CACHE_SCHEMA_VERSION, value: snapshot, savedAt: Date.now() })
      )
      const cached = readCache('presence', isPresenceSnapshot)
      expect(cached).not.toBeNull()
      expect(cached?.complete).toBe(true)
    })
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
