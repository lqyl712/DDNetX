import type { DdnetxApi, PresenceSnapshot, Result, WatchPlayer } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import WatchlistPage from '@/pages/WatchlistPage.vue'
import { useDataStore } from '@/stores/data'
import i18n from '@/i18n'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

const players: WatchPlayer[] = [
  {
    id: 1,
    name: 'Alice',
    clan: 'CL',
    category: '队友',
    note: '备注',
    enabled: true,
    starred: true,
    starGroup: '队友',
    source: 'manual',
    createdAt: '',
    updatedAt: ''
  }
]

const snapshot: PresenceSnapshot = {
  watched: [
    {
      playerId: 1,
      name: 'Alice',
      clan: 'CL',
      state: 'online',
      matches: [
        {
          name: 'Alice',
          clan: 'CL',
          serverAddress: 'server:DDNet GER',
          serverName: 'DDNet GER',
          serverLocation: 'GER',
          map: 'Kobra',
          gameType: 'DDNet',
          score: 0,
          team: 0,
          afk: false,
          skin: { name: 'default' }
        }
      ],
      lastSeenAt: null,
      lastChangedAt: new Date(Date.now() - 3600_000).toISOString()
    }
  ],
  self: null,
  selfServer: null,
  updatedAt: '',
  source: 'official',
  complete: true
}

describe('WatchlistPage smoke', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
    window.ddnetx = {
      app: {} as DdnetxApi['app'],
      settings: {} as DdnetxApi['settings'],
      watchlist: {
        list: vi.fn(async () => ok(players)),
        add: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
        importFromConfig: vi.fn(),
        snapshotConfig: vi.fn()
      } as unknown as DdnetxApi['watchlist'],
      data: {} as unknown as DdnetxApi['data'],
      presence: {} as unknown as DdnetxApi['presence'],
      history: {} as unknown as DdnetxApi['history'],
      notifications: {} as unknown as DdnetxApi['notifications'],
      playerIndex: {} as DdnetxApi['playerIndex'],
      updater: {} as DdnetxApi['updater'],
      events: {} as DdnetxApi['events']
    } as unknown as DdnetxApi
  })

  it('renders 6 columns with map, server and duration for a starred online player', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/watchlist', component: WatchlistPage },
        { path: '/players/:name', component: { template: '<div />' } },
        { path: '/maps/:name', component: { template: '<div />' } },
        { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
      ]
    })
    await router.push('/watchlist')
    await router.isReady()
    // VirtualList 依赖真实滚动容器高度，jsdom 里测不到；这里把它摊平成普通列表，
    // 只验证行模板本身的列与内容。
    const wrapper = mount(WatchlistPage, {
      global: {
        plugins: [router, i18n],
        stubs: {
          VirtualList: {
            props: ['items'],
            template:
              '<div><div v-for="(item, index) in items" :key="index"><slot :item="item" :index="index" /></div></div>'
          }
        }
      }
    })
    const data = useDataStore()
    data.presence = snapshot
    await wrapper.vm.$nextTick()
    await new Promise((r) => setTimeout(r, 50))
    await wrapper.vm.$nextTick()

    const text = wrapper.text()
    expect(text).toContain('Alice')
    expect(text).toContain('Kobra')
    expect(text).toContain('DDNet GER')
    expect(text).toContain('在线')
    expect(text).toContain('[CL]')
    expect(text).toContain('在线时长')
    expect(wrapper.find('[data-testid="watchlist-summary"]').text()).toContain('在线 1')
    const mapLink = wrapper.findAll('a').find((a) => a.text() === 'Kobra')
    expect(mapLink?.attributes('href')).toBe('/maps/Kobra')
  })
})
