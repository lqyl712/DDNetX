import type { DdnetxApi, Result, ServerInfo, ServerQueryResult } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import ServersPage from '@/pages/ServersPage.vue'
import ServerDetailPage from '@/pages/ServerDetailPage.vue'
import { useDataStore } from '@/stores/data'
import i18n from '@/i18n'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function makeServer(overrides: Partial<ServerInfo> & { name: string; address: string }): ServerInfo {
  return {
    addresses: [overrides.address],
    location: 'EU:DE',
    gameType: 'DDraceNetwork',
    version: '18.0',
    map: 'Kobra',
    mapSha256: '',
    maxPlayers: 64,
    maxClients: 64,
    passworded: false,
    requiresLogin: false,
    playerCount: 0,
    clients: [],
    clientsReported: true,
    ...overrides
  }
}

const fast = makeServer({ name: "Fast", address: "tw-0.6+udp://1.1.1.1:8303", playerCount: 1 })
const crowded = makeServer({ name: "Crowded", address: "tw-0.6+udp://2.2.2.2:8303", playerCount: 40 })
const mid = makeServer({ name: "Mid", address: "tw-0.6+udp://3.3.3.3:8303", playerCount: 5 })

function serverResult(servers: ServerInfo[]): ServerQueryResult {
  return {
    servers,
    total: servers.length,
    updatedAt: '2026-12-12T00:00:00.000Z',
    source: 'official',
    complete: true,
    reportedKeys: servers.map((s) => s.address),
    reportedCount: servers.length
  }
}

function createApi(servers: ServerInfo[], pings: Record<string, number | null> = {}): DdnetxApi {
  return {
    app: {} as DdnetxApi['app'],
    settings: {} as DdnetxApi['settings'],
    watchlist: {} as DdnetxApi['watchlist'],
    data: {
      getServers: vi.fn(async () => ok(serverResult(servers))),
      // 主进程按地址查缓存；找不到返回 null（不抛错）。
      getServer: vi.fn(async (address: string) => ok(servers.find((s) => s.address === address) ?? null)),
      pingServers: vi.fn(async (addresses: string[]) =>
        ok(addresses.map((address) => ({ address, ping: pings[address] ?? null, outcome: 'ok' as const })))
      )
    } as unknown as DdnetxApi['data'],
    presence: {} as unknown as DdnetxApi['presence'],
    history: {} as unknown as DdnetxApi['history'],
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
      { path: '/servers', component: ServersPage },
      { path: '/servers/:address', component: ServerDetailPage },
      { path: '/maps/:name', component: { template: '<div />' } },
      { path: '/players/:name', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
    ]
  })
}

describe('ServersPage default sort', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('defaults to sorting by ping and re-sorts once pings arrive', async () => {
    // 关键：首帧 ping 全是 undefined → 退化成按人数；探测回来后必须重排。
    window.ddnetx = createApi([fast, crowded, mid], {
      'tw-0.6+udp://1.1.1.1:8303': 10,
      'tw-0.6+udp://2.2.2.2:8303': 200,
      'tw-0.6+udp://3.3.3.3:8303': 50
    })

    const router = makeRouter()
    await router.push('/servers')
    await router.isReady()
    const wrapper = mount(ServersPage, {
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
    data.servers = [fast, crowded, mid]
    await wrapper.vm.$nextTick()

    // 等待 ping 探测完成（debounce 200ms + 请求）。
    await new Promise((r) => setTimeout(r, 400))
    await wrapper.vm.$nextTick()

    const names = wrapper.findAll('[data-testid="server-row-name"]').map((el) => el.text())
    expect(names).toEqual(['Fast', 'Mid', 'Crowded'])
  })
})
describe('ServerDetailPage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('renders the server found in the store by address', async () => {
    window.ddnetx = createApi([fast, crowded, mid])
    const router = makeRouter()
    await router.push('/servers/' + encodeURIComponent(fast.address))
    await router.isReady()

    const wrapper = mount(ServerDetailPage, { global: { plugins: [router, i18n] } })
    const data = useDataStore()
    data.servers = [fast, crowded, mid]
    await wrapper.vm.$nextTick()
    await new Promise((r) => setTimeout(r, 50))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="page-server-detail"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Fast')
    expect(wrapper.text()).toContain('tw-0.6+udp://1.1.1.1:8303')
    expect(wrapper.text()).toContain('Kobra')
    // 地图链接到地图详情页。
    const mapLink = wrapper.find('[data-testid="server-detail-map"]')
    expect(mapLink.attributes('href')).toBe('/maps/Kobra')
  })

  it('shows the not-found state with a way back to the list', async () => {
    window.ddnetx = createApi([fast])
    const router = makeRouter()
    await router.push('/servers/' + encodeURIComponent('tw-0.6+udp://9.9.9.9:8303'))
    await router.isReady()

    const wrapper = mount(ServerDetailPage, { global: { plugins: [router, i18n] } })
    await wrapper.vm.$nextTick()
    await new Promise((r) => setTimeout(r, 50))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('未找到该服务器')
    const back = wrapper.findAll('button').find((el) => el.text().includes('返回服务器列表'))
    expect(back).toBeTruthy()
    await back!.trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/servers')
  })
})
