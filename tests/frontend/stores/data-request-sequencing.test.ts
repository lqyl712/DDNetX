import type {
  AppSettings,
  BootstrapData,
  DdnetxApi,
  LatestFinish,
  PlayerDetail,
  Result,
  ServerQueryResult
} from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const settings: AppSettings = {
  version: 1,
  locale: 'zh-CN',
  theme: 'dark',
  identity: { playerName: 'Tester', clan: '', source: 'manual' },
  watchlistMode: 'independent',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 600,
  rankRefreshSeconds: 600,
  presenceRefreshSeconds: 5,
  renameBlacklist: [],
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

const bootstrap: BootstrapData = {
  version: '0.1.0',
  platform: 'win32',
  settings,
  identityNeedsConfirmation: false,
  configPath: null,
  userDataPath: 'C:/ddnetx',
  databaseReady: true
}

function serverResult(name: string, updatedAt: string): ServerQueryResult {
  return {
    servers: [
      {
        address: `${name}:8303`,
        addresses: [`${name}:8303`],
        name,
        map: 'Test',
        gameType: 'DM',
        playerCount: 0,
        maxPlayers: 16,
        maxClients: 16,
        mapSha256: '',
        location: '',
        version: '',
        passworded: false,
        requiresLogin: false,
        clients: [],
        // 契约必填：本帧数据源是否返回了 clients 数组（与覆盖度语义相关，本用例不关心）。
        clientsReported: true
      }
    ],
    total: 1,
    updatedAt,
    source: 'official',
    complete: true,
    // 契约必填：本帧 clients 可信的服务器键 / 数量。本用例只测请求时序，补足形状即可。
    reportedKeys: [`${name}:8303`],
    reportedCount: 1
  }
}

function latestResult(map: string): LatestFinish[] {
  return [
    {
      timestamp: 1,
      map,
      name: 'Alice',
      visibleName: 'Alice',
      time: '1:00',
      server: 's'
    }
  ]
}

function playerDetail(name: string): PlayerDetail {
  return {
    name,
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
}

function createApi(overrides: Partial<DdnetxApi['data']> = {}): DdnetxApi {
  return {
    app: { bootstrap: vi.fn(async () => ok(bootstrap)) } as unknown as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {} as DdnetxApi['watchlist'],
    data: {
      getServers: vi.fn(async () => ok(serverResult('a', ''))),
      getLatest: vi.fn(async () => ok([])),
      getPlayer: vi.fn(async () => ok(playerDetail('Tester'))),
      getPlayerPoints: vi.fn(async () => ok([])),
      getSkins: vi.fn(async () => ok([])),
      ...overrides
    } as unknown as DdnetxApi['data'],
    presence: {} as DdnetxApi['presence'],
    history: {} as DdnetxApi['history'],
    notifications: {} as DdnetxApi['notifications'],
    playerIndex: {} as DdnetxApi['playerIndex'],
    updater: {} as DdnetxApi['updater'],
    events: {} as DdnetxApi['events']
  } as unknown as DdnetxApi
}

describe('data store request sequencing', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('ignores a stale server response that resolves after a newer one', async () => {
    const slow = deferred<Result<ServerQueryResult>>()
    const fast = deferred<Result<ServerQueryResult>>()
    let call = 0
    window.ddnetx = createApi({
      getServers: vi.fn(() => {
        call += 1
        return call === 1 ? slow.promise : fast.promise
      })
    })
    const data = useDataStore()

    const first = data.fetchServers()
    const second = data.fetchServers()

    fast.resolve(ok(serverResult('newer', 'newer')))
    await second
    slow.resolve(ok(serverResult('older', 'older')))
    await first

    // 慢响应后到：不得把新数据覆盖成旧数据。
    expect(data.servers).toHaveLength(1)
    expect(data.servers[0].name).toBe('newer')
    expect(data.serverTotal).toBe(1)
    expect(data.serverStatus).toBe('ready')
  })

  it('ignores a stale latest-finishes response', async () => {
    const slow = deferred<Result<LatestFinish[]>>()
    const fast = deferred<Result<LatestFinish[]>>()
    let call = 0
    window.ddnetx = createApi({
      getLatest: vi.fn(() => {
        call += 1
        return call === 1 ? slow.promise : fast.promise
      })
    })
    const data = useDataStore()

    const first = data.fetchLatest()
    const second = data.fetchLatest()

    fast.resolve(ok(latestResult('NewerMap')))
    await second
    slow.resolve(ok(latestResult('OlderMap')))
    await first

    expect(data.latestFinishes[0]?.map).toBe('NewerMap')
  })

  it('keeps a newer failure from being overwritten by a stale success', async () => {
    const slow = deferred<Result<ServerQueryResult>>()
    const fast = deferred<Result<ServerQueryResult>>()
    let call = 0
    window.ddnetx = createApi({
      getServers: vi.fn(() => {
        call += 1
        return call === 1 ? slow.promise : fast.promise
      })
    })
    const data = useDataStore()

    const first = data.fetchServers()
    const second = data.fetchServers()

    fast.resolve({
      ok: false,
      error: { code: 'NETWORK', message: 'boom', retryable: true }
    })
    await second
    expect(data.serverStatus).toBe('error')

    slow.resolve(ok(serverResult('stale', 'stale')))
    await first

    // 过期成功不得把状态改回 ready，也不得写入数据。
    expect(data.serverStatus).toBe('error')
    expect(data.servers).toHaveLength(0)
  })
})

describe('data store identity profile sequencing', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  async function bootApp(name: string) {
    const app = useAppStore()
    window.ddnetx = createApi({
      getPlayer: vi.fn(async (_playerName: string) => ok(playerDetail(name)))
    })
    await app.bootstrap()
    return app
  }

  it('drops a stale identity profile response after the name changes', async () => {
    const app = await bootApp('Alice')
    const data = useDataStore()
    const slow = deferred<Result<PlayerDetail>>()
    const fast = deferred<Result<PlayerDetail>>()
    let call = 0
    ;(window.ddnetx as DdnetxApi).data.getPlayer = vi.fn(() => {
      call += 1
      return call === 1 ? slow.promise : fast.promise
    })

    const first = data.loadIdentityProfile(true)
    const second = data.loadIdentityProfile(true)

    fast.resolve(ok(playerDetail('Alice')))
    await second
    slow.resolve(ok(playerDetail('Ghost')))
    await first

    expect(data.identityProfile?.name).toBe('Alice')
    expect(app.identityName).toBe('Tester')
  })

  it('discards an in-flight response once the identity is cleared', async () => {
    const app = await bootApp('Alice')
    const data = useDataStore()
    const slow = deferred<Result<PlayerDetail>>()
    ;(window.ddnetx as DdnetxApi).data.getPlayer = vi.fn(() => slow.promise)

    const pending = data.loadIdentityProfile(true)
    // 身份名被清空：清空本身会递增序号，让在途响应失效。
    app.settings = { ...app.settings!, identity: { ...app.settings!.identity, playerName: '' } }
    await data.loadIdentityProfile()
    slow.resolve(ok(playerDetail('Stale')))
    await pending

    expect(data.identityProfile).toBeNull()
    expect(data.identityProfileStatus).toBe('idle')
  })
})
