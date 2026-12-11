import type {
  AppSettings,
  BootstrapData,
  DdnetxApi,
  HistoryEvent,
  NotificationRecord,
  PresenceSnapshot,
  Result
} from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDataStore } from '@/stores/data'
import { useHistoryStore } from '@/stores/history'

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

const event: HistoryEvent = {
  id: 1,
  playerName: 'Alice',
  type: 'online',
  serverAddress: 'a',
  serverName: 'S',
  map: 'Test',
  payload: {},
  createdAt: '2026-10-08T00:00:00.000Z'
}

const notification: NotificationRecord = {
  id: 1,
  type: 'presence-online',
  eventKey: 'k',
  title: 't',
  body: 'b',
  payload: {},
  createdAt: '2026-10-08T00:00:00.000Z',
  readAt: null
}

function createApi(overrides: {
  history?: Partial<DdnetxApi['history']>
  notifications?: Partial<DdnetxApi['notifications']>
  data?: Partial<DdnetxApi['data']>
  presence?: Partial<DdnetxApi['presence']>
} = {}): DdnetxApi {
  return {
    app: {
      bootstrap: vi.fn(async () => ok(bootstrap))
    } as unknown as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {} as DdnetxApi['watchlist'],
    data: {
      getServers: vi.fn(async () => ok({ servers: [], total: 0, updatedAt: '', source: 'cache', complete: true })),
      getLatest: vi.fn(async () => ok([])),
      getPlayerPoints: vi.fn(async () => ok([])),
      ...overrides.data
    } as unknown as DdnetxApi['data'],
    presence: {
      snapshot: vi.fn(async () =>
        ok({ watched: [], self: null, selfServer: null, updatedAt: '', source: 'cache' as const, complete: true })
      ),
      refresh: vi.fn(async () =>
        ok({ watched: [], self: null, selfServer: null, updatedAt: '', source: 'cache' as const, complete: true })
      ),
      ...overrides.presence
    } as unknown as DdnetxApi['presence'],
    history: {
      query: vi.fn(async () => ok({ events: [event], total: 1 })),
      clear: vi.fn(async () => ok(undefined)),
      export: vi.fn(async () => ok('')),
      ...overrides.history
    } as unknown as DdnetxApi['history'],
    notifications: {
      list: vi.fn(async () => ok([notification])),
      markAllRead: vi.fn(async () => ok(undefined)),
      ...overrides.notifications
    } as unknown as DdnetxApi['notifications'],
    playerIndex: {} as DdnetxApi['playerIndex'],
    updater: {} as DdnetxApi['updater'],
    events: {} as DdnetxApi['events']
  } as unknown as DdnetxApi
}

describe('history store status isolation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('keeps notification errors out of the events status', async () => {
    window.ddnetx = createApi({
      notifications: {
        list: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'boom', message: '通知加载失败', retryable: true }
        }))
      }
    })
    const history = useHistoryStore()

    await history.queryEvents()
    expect(history.eventsStatus).toBe('ready')
    expect(history.eventsError).toBe('')

    await history.fetchNotifications()
    expect(history.notificationsStatus).toBe('error')
    expect(history.notificationsError).toContain('通知加载失败')
    // 历史事件的状态不能被通知的失败污染。
    expect(history.eventsStatus).toBe('ready')
    expect(history.eventsError).toBe('')
  })

  it('keeps events errors out of the notifications status', async () => {
    window.ddnetx = createApi({
      history: {
        query: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'boom', message: '历史加载失败', retryable: true }
        }))
      }
    })
    const history = useHistoryStore()

    await history.fetchNotifications()
    expect(history.notificationsStatus).toBe('ready')

    await history.queryEvents()
    expect(history.eventsStatus).toBe('error')
    expect(history.notificationsStatus).toBe('ready')
    expect(history.notificationsError).toBe('')
  })

  it('keeps legacy status/error aliases readable', async () => {
    window.ddnetx = createApi()
    const history = useHistoryStore()
    await history.queryEvents()
    expect(history.status).toBe('ready')
    expect(history.error).toBe('')
  })
})

describe('data store request ordering', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('ignores a stale presence response that resolves after a newer one', async () => {
    const slow = deferred<Result<PresenceSnapshot>>()
    const fast = deferred<Result<PresenceSnapshot>>()
    let call = 0
    window.ddnetx = createApi({
      presence: {
        snapshot: vi.fn(() => {
          call += 1
          return call === 1 ? slow.promise : fast.promise
        })
      }
    })
    const data = useDataStore()

    const first = data.fetchPresence()
    const second = data.fetchPresence()

    // 后发的请求先返回，先发的请求后返回 —— 旧响应不得覆盖新响应。
    fast.resolve(
      ok({
        watched: [{ playerId: 2, name: 'Newer', clan: '', state: 'online', matches: [], lastSeenAt: null, lastChangedAt: null }],
        self: null,
        selfServer: null,
        updatedAt: 'newer',
        source: 'official',
        complete: true
      })
    )
    await second
    slow.resolve(
      ok({
        watched: [{ playerId: 1, name: 'Older', clan: '', state: 'online', matches: [], lastSeenAt: null, lastChangedAt: null }],
        self: null,
        selfServer: null,
        updatedAt: 'older',
        source: 'official',
        complete: true
      })
    )
    await first

    expect(data.presence?.updatedAt).toBe('newer')
    expect(data.presenceStatus).toBe('ready')
  })

  it('lets a pushed snapshot invalidate in-flight requests', async () => {
    const slow = deferred<Result<PresenceSnapshot>>()
    window.ddnetx = createApi({
      presence: { snapshot: vi.fn(() => slow.promise) }
    })
    const data = useDataStore()

    const pending = data.fetchPresence()
    data.applyPresenceSnapshot({
      watched: [],
      self: null,
      selfServer: null,
      updatedAt: 'pushed',
      source: 'official',
      complete: true
    })
    slow.resolve(
      ok({
        watched: [],
        self: null,
        selfServer: null,
        updatedAt: 'stale',
        source: 'official',
        complete: true
      })
    )
    await pending

    expect(data.presence?.updatedAt).toBe('pushed')
  })
})

describe('data store player points TTL', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('refetches player points after resetPlayerPoints', async () => {
    const getPlayerPoints = vi.fn(async (names: string[]) =>
      ok(
        names.map((name) => ({
          name,
          points: 1,
          rank: null,
          fetchedAt: '',
          source: 'official' as const
        }))
      )
    )
    window.ddnetx = createApi({ data: { getPlayerPoints } })
    const data = useDataStore()

    await data.loadPlayerPoints(['Alice'])
    expect(getPlayerPoints).toHaveBeenCalledTimes(1)
    expect(data.playerPointsFor('alice')?.points).toBe(1)

    // 命中新鲜缓存：不再请求。
    await data.loadPlayerPoints(['Alice'])
    expect(getPlayerPoints).toHaveBeenCalledTimes(1)

    // 手动刷新后必须重新请求，否则「刷新」永远看不到新数据。
    data.resetPlayerPoints()
    await data.loadPlayerPoints(['Alice'])
    expect(getPlayerPoints).toHaveBeenCalledTimes(2)
  })
})
