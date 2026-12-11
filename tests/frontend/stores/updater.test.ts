import type { DdnetxApi, Result, UpdateState } from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUpdaterStore } from '@/stores/updater'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function makeState(patch: Partial<UpdateState> = {}): UpdateState {
  return {
    status: 'idle',
    currentVersion: '1.0.5',
    installKind: 'nsis',
    latest: null,
    progress: 0,
    transferred: 0,
    total: 0,
    error: null,
    canAutoUpdate: true,
    skipped: false,
    checkedAt: null,
    ...patch
  }
}

let capturedListener: ((state: UpdateState) => void) | null = null

function createApi(overrides: Partial<DdnetxApi['updater']> = {}): DdnetxApi {
  return {
    app: {} as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {} as DdnetxApi['watchlist'],
    data: {} as DdnetxApi['data'],
    presence: {} as DdnetxApi['presence'],
    history: {} as DdnetxApi['history'],
    notifications: {} as DdnetxApi['notifications'],
    playerIndex: {} as DdnetxApi['playerIndex'],
    updater: {
      getState: vi.fn(async () => ok(makeState())),
      check: vi.fn(async () => ok(makeState({ status: 'not-available' }))),
      download: vi.fn(async () => ok(makeState({ status: 'ready', progress: 100 }))),
      install: vi.fn(async () => ok(undefined)),
      skip: vi.fn(async () => ok(undefined)),
      clearSkip: vi.fn(async () => ok(makeState())),
      ...overrides
    },
    events: {
      onSyncProgress: vi.fn(() => () => undefined),
      onPresenceChanged: vi.fn(() => () => undefined),
      onNotification: vi.fn(() => () => undefined),
      onDeepLink: vi.fn(() => () => undefined),
      onRefreshRequest: vi.fn(() => () => undefined),
      onUpdateState: vi.fn((cb: (state: UpdateState) => void) => {
        capturedListener = cb
        return () => undefined
      })
    }
  } as unknown as DdnetxApi
}

describe('updater store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    capturedListener = null
  })

  it('refresh 从后端拉取状态', async () => {
    window.ddnetx = createApi()
    const store = useUpdaterStore()
    await store.refresh()
    expect(store.state.status).toBe('idle')
    expect(store.state.currentVersion).toBe('1.0.5')
  })

  it('check 后反映新版本，并推导 hasUpdate', async () => {
    const latest = {
      version: '1.0.6',
      notes: '修复若干问题',
      publishedAt: '',
      size: 100,
      sha256: null,
      downloadUrl: 'https://example.com/a.exe',
      releaseUrl: 'https://example.com/release'
    }
    window.ddnetx = createApi({
      check: vi.fn(async () => ok(makeState({ status: 'available', latest })))
    })
    const store = useUpdaterStore()
    await store.check()
    expect(store.hasUpdate).toBe(true)
    expect(store.latestVersion).toBe('1.0.6')
    expect(store.notes).toBe('修复若干问题')
  })

  it('skip 后标记 skipped 并回到 not-available', async () => {
    const latest = {
      version: '1.0.6',
      notes: '',
      publishedAt: '',
      size: 100,
      sha256: null,
      downloadUrl: '',
      releaseUrl: null
    }
    window.ddnetx = createApi({
      check: vi.fn(async () => ok(makeState({ status: 'available', latest })))
    })
    const store = useUpdaterStore()
    await store.check()
    await store.skip()
    expect(store.state.skipped).toBe(true)
    expect(store.state.status).toBe('not-available')
  })

  it('推送事件会更新 store 状态', () => {
    window.ddnetx = createApi()
    const store = useUpdaterStore()
    store.installEventBridge()
    expect(capturedListener).not.toBeNull()
    capturedListener?.(makeState({ status: 'downloading', progress: 42, transferred: 42, total: 100 }))
    expect(store.state.progress).toBe(42)
    expect(store.downloading).toBe(true)
  })

  it('事件桥是幂等的：App 与 AboutTab 重复安装只订阅一次', () => {
    const api = createApi()
    window.ddnetx = api
    const store = useUpdaterStore()

    const disposeApp = store.installEventBridge()
    const disposeAbout = store.installEventBridge()

    // 重复安装不得注册第二个监听，否则同一推送会被应用两次。
    expect(api.events.onUpdateState).toHaveBeenCalledTimes(1)

    // 只要还有一个持有者，桥就必须保持存活（AboutTab 卸载不能拆掉顶栏的桥）。
    disposeAbout()
    expect(api.events.onUpdateState).toHaveBeenCalledTimes(1)
    disposeApp()
  })

  it('最后一个持有者释放后才拆除底层监听', () => {
    const listeners: Array<(state: UpdateState) => void> = []
    const api = createApi()
    api.events.onUpdateState = vi.fn((cb: (state: UpdateState) => void) => {
      listeners.push(cb)
      return () => {
        const index = listeners.indexOf(cb)
        if (index >= 0) {
          listeners.splice(index, 1)
        }
      }
    }) as unknown as DdnetxApi['events']['onUpdateState']
    window.ddnetx = api

    const store = useUpdaterStore()
    const disposeA = store.installEventBridge()
    const disposeB = store.installEventBridge()
    expect(listeners).toHaveLength(1)

    disposeA()
    expect(listeners).toHaveLength(1)
    disposeB()
    expect(listeners).toHaveLength(0)
  })
})
