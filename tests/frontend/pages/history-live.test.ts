import type {
  AppSettings,
  BootstrapData,
  DdnetxApi,
  HistoryEvent,
  PresenceSnapshot,
  Result
} from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import HistoryPage from '@/pages/HistoryPage.vue'
import { useDataStore } from '@/stores/data'
import { useHistoryStore } from '@/stores/history'
import i18n from '@/i18n'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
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

function presenceSnapshot(updatedAt: string): PresenceSnapshot {
  return {
    watched: [],
    self: null,
    selfServer: null,
    updatedAt,
    source: 'official',
    complete: true
  }
}

function createApi(query: ReturnType<typeof vi.fn>): DdnetxApi {
  return {
    app: {
      bootstrap: vi.fn(async () => ok(bootstrap))
    } as unknown as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {} as DdnetxApi['watchlist'],
    data: {} as unknown as DdnetxApi['data'],
    presence: {} as unknown as DdnetxApi['presence'],
    history: {
      query,
      clear: vi.fn(async () => ok(undefined)),
      export: vi.fn(async () => ok(''))
    } as unknown as DdnetxApi['history'],
    notifications: {} as DdnetxApi['notifications'],
    playerIndex: {} as DdnetxApi['playerIndex'],
    updater: {} as DdnetxApi['updater'],
    events: {} as DdnetxApi['events']
  } as unknown as DdnetxApi
}

let pinia: Pinia

async function mountHistory() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/history', component: HistoryPage },
      { path: '/watchlist', component: { template: '<div />' } },
      { path: '/players/:name', component: { template: '<div />' } },
      { path: '/maps/:name', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
    ]
  })
  await router.push('/history')
  await router.isReady()
  return mount(HistoryPage, { global: { plugins: [pinia, i18n, router] } })
}

describe('HistoryPage live refresh', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
    vi.useFakeTimers()
  })

  it('re-queries events when the presence snapshot changes', async () => {
    const query = vi.fn(async () => ok({ events: [event], total: 1 }))
    window.ddnetx = createApi(query)

    const wrapper = await mountHistory()
    // mount 时拉一次。
    expect(query).toHaveBeenCalledTimes(1)

    const data = useDataStore()
    const history = useHistoryStore()
    data.presence = presenceSnapshot('2026-10-08T10:00:00.000Z')
    await flushPromises()
    // 防抖窗口内不应立即重查。
    expect(query).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1600)
    await flushPromises()
    expect(query.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(history.eventsStatus).toBe('ready')

    wrapper.unmount()
    vi.useRealTimers()
  })

  it('does not stack queries while the previous one is still loading', async () => {
    const pending: Array<(value: Result<{ events: HistoryEvent[]; total: number }>) => void> = []
    const query = vi.fn(
      () =>
        new Promise<Result<{ events: HistoryEvent[]; total: number }>>((resolve) => {
          pending.push(resolve)
        })
    )
    window.ddnetx = createApi(query)

    const wrapper = await mountHistory()
    const data = useDataStore()
    data.presence = presenceSnapshot('2026-10-08T10:00:00.000Z')
    await flushPromises()

    vi.advanceTimersByTime(1600)
    await flushPromises()
    // 首次请求仍挂起，第二次触发必须被跳过。
    expect(query).toHaveBeenCalledTimes(1)

    pending[0]?.(ok({ events: [event], total: 1 }))
    await flushPromises()

    wrapper.unmount()
    vi.useRealTimers()
  })
})
