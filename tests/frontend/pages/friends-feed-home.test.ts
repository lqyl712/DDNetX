import type { DdnetxApi, HistoryEvent, Result } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import HistoryPage from '@/pages/HistoryPage.vue'
import Sidebar from '@/components/layout/Sidebar.vue'
import { useHistoryStore } from '@/stores/history'
import { useUiStore } from '@/stores/ui'
import i18n from '@/i18n'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function createApi(): DdnetxApi {
  return {
    app: {} as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {
      list: vi.fn(async () => ok([]))
    } as unknown as DdnetxApi['watchlist'],
    data: {} as unknown as DdnetxApi['data'],
    presence: {} as unknown as DdnetxApi['presence'],
    history: {
      query: vi.fn(async () => ok({ events: [], total: 0 })),
      clear: vi.fn(async () => ok(undefined)),
      export: vi.fn(async () => ok(''))
    } as unknown as DdnetxApi['history'],
    notifications: {} as unknown as DdnetxApi['notifications'],
    playerIndex: {} as DdnetxApi['playerIndex'],
    updater: {} as DdnetxApi['updater'],
    events: {} as DdnetxApi['events']
  } as unknown as DdnetxApi
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/history' },
      { path: '/history', component: HistoryPage },
      { path: '/dashboard', component: { template: '<div />' } },
      { path: '/watchlist', component: { template: '<div />' } },
      { path: '/online', component: { template: '<div />' } },
      { path: '/servers', component: { template: '<div />' } },
      { path: '/maps', component: { template: '<div />' } },
      { path: '/rankings', component: { template: '<div />' } },
      { path: '/settings', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
    ]
  })
}

describe('friends-feed homepage shell', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    window.ddnetx = createApi()
  })

  it('puts 好友动态 first and 概览 second in the sidebar, keeping test ids', async () => {
    const router = makeRouter()
    await router.push('/history')
    await router.isReady()
    // 侧栏默认收起时只渲染图标，文字标签不会出现在 DOM 里。
    useUiStore().sidebarCollapsed = false
    const wrapper = mount(Sidebar, { global: { plugins: [router, i18n] } })

    const ids = wrapper.findAll('[data-testid^="nav-"]').map((el) => el.attributes('data-testid'))
    expect(ids.slice(0, 4)).toEqual(['nav-history', 'nav-dashboard', 'nav-watchlist', 'nav-online'])
    expect(wrapper.text()).toContain('好友动态')
    expect(wrapper.text()).toContain('概览')
  })

  it('renders the custom empty state with a link to the watchlist', async () => {
    const router = makeRouter()
    await router.push('/history')
    await router.isReady()
    const wrapper = mount(HistoryPage, { global: { plugins: [router, i18n] } })
    await new Promise((r) => setTimeout(r, 50))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('还没有好友动态。好友上下线、换服、完图时会自动记录在这里。')
    const button = wrapper.findAll('button').find((el) => el.text().includes('前往关注列表'))
    expect(button).toBeTruthy()
    await button!.trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/watchlist')
  })

  it('does not flash the empty state on the first paint', async () => {
    // 关键回归：eventsStatus 初始为 'idle'（还没发起过查询），此时 events 为空。
    // 旧绑定 loading = (status === 'loading' && events.length === 0) 在首帧为 false，
    // 而 empty 为 true → 首页先闪一下「还没有好友动态」再出内容。
    //
    // 注意不能只断言「mount 之后文本里是加载态」：onMounted 里的 loadEvents()
    // 会同步把 status 置成 'loading'，等下一个 tick 再看已经看不出首帧的差异。
    // 必须捕获**第一次渲染**时传给 PageState 的 props。
    const firstRenders: Array<{ loading: boolean; empty: boolean }> = []
    const PageStateSpy = defineComponent({
      props: {
        loading: { type: Boolean, default: false },
        empty: { type: Boolean, default: false }
      },
      render() {
        firstRenders.push({ loading: this.loading, empty: this.empty })
        return null
      }
    })

    const router = makeRouter()
    await router.push('/history')
    await router.isReady()

    const history = useHistoryStore()
    history.eventsStatus = 'idle'
    history.events = []
    // 查询一直挂起，模拟真实启动瞬间「还没拿到数据」。
    window.ddnetx = {
      ...createApi(),
      history: {
        query: vi.fn(
          () => new Promise<Result<{ events: HistoryEvent[]; total: number }>>(() => {})
        ),
        clear: vi.fn(async () => ok(undefined)),
        export: vi.fn(async () => ok(''))
      } as unknown as DdnetxApi['history']
    } as unknown as DdnetxApi

    mount(HistoryPage, {
      global: { plugins: [router, i18n], stubs: { PageState: PageStateSpy } }
    })
    await Promise.resolve()

    // 首帧：idle + 空事件 → 必须走加载态，绝不能是空态。
    expect(firstRenders.length).toBeGreaterThan(0)
    expect(firstRenders[0]).toEqual({ loading: true, empty: true })

    // 查询完成、结果确实为空 → 这时才允许渲染空态。
    history.eventsStatus = 'ready'
    history.events = []
    await Promise.resolve()
    const last = firstRenders[firstRenders.length - 1]
    expect(last).toEqual({ loading: false, empty: true })
  })

  it('shows the loading state on screen while the first query is pending', async () => {
    // 用户可见的版本：首帧到查询返回之间，屏幕上必须是「正在加载数据」。
    const router = makeRouter()
    await router.push('/history')
    await router.isReady()

    const history = useHistoryStore()
    history.eventsStatus = 'idle'
    history.events = []
    window.ddnetx = {
      ...createApi(),
      history: {
        query: vi.fn(
          () => new Promise<Result<{ events: HistoryEvent[]; total: number }>>(() => {})
        ),
        clear: vi.fn(async () => ok(undefined)),
        export: vi.fn(async () => ok(''))
      } as unknown as DdnetxApi['history']
    } as unknown as DdnetxApi

    const wrapper = mount(HistoryPage, { global: { plugins: [router, i18n] } })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('正在加载数据')
    expect(wrapper.text()).not.toContain('还没有好友动态')

    history.eventsStatus = 'ready'
    history.events = []
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('还没有好友动态')
    expect(wrapper.text()).not.toContain('正在加载数据')
  })

  it('renders cached content instead of a spinner when the bridge is offline', async () => {
    // 'offline' 表示「有缓存但桥接不可用」，不是加载中——不能转圈。
    const router = makeRouter()
    await router.push('/history')
    await router.isReady()

    const history = useHistoryStore()
    history.eventsStatus = 'offline'
    history.events = [
      {
        id: 1,
        playerName: 'Alice',
        type: 'online',
        serverAddress: 'a',
        serverName: 'S',
        map: 'Test',
        payload: {},
        createdAt: '2026-10-08T00:00:00.000Z'
      }
    ]

    const wrapper = mount(HistoryPage, { global: { plugins: [router, i18n] } })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).not.toContain('正在加载数据')
    expect(wrapper.text()).toContain('Alice')
  })
})
