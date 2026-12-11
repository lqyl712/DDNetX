import type { DdnetxApi, MapQueryResult, RankQueryResult, Result } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import i18n from '@/i18n'
import MapsPage from '@/pages/MapsPage.vue'
import RankingsPage from '@/pages/RankingsPage.vue'
import { CACHE_SCHEMA_VERSION } from '@/utils/cache'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

const emptyMaps: MapQueryResult = {
  maps: [],
  total: 0,
  updatedAt: '2026-10-08T00:00:00.000Z',
  source: 'official'
}

const emptyRanks: RankQueryResult = {
  entries: [],
  total: 0,
  updatedAt: '2026-10-08T00:00:00.000Z',
  source: 'official'
}

let pinia: Pinia

/** 直接写入 localStorage，模拟上一次会话遗留的查询缓存。 */
function seedCache(key: string, value: unknown): void {
  window.localStorage.setItem(
    `ddnetx:web-cache:${key}`,
    JSON.stringify({ version: CACHE_SCHEMA_VERSION, value, savedAt: Date.now() })
  )
}

function cacheKeys(): string[] {
  const keys: string[] = []
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (key) {
      keys.push(key)
    }
  }
  return keys
}


async function mountPage(component: unknown, path: string, api: DdnetxApi) {
  window.ddnetx = api
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path, component: component as never },
      // 表格里的 RouterLink 指向详情页，这里给个占位路由避免解析告警。
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
    ]
  })
  await router.push(path)
  await router.isReady()
  return mount(component as never, { global: { plugins: [pinia, i18n, router] } })
}

describe('MapsPage cache key includes the query', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
  })

  it('does not reuse a search-result cache as the unfiltered cache', async () => {
    // 形状必须满足 isMapQueryResult 的守卫，否则缓存会被当作脏数据丢弃。
    const mapRow = (name: string) => ({
      name,
      type: 'Race',
      points: 1,
      difficulty: 1,
      mapper: 'm',
      release: null,
      width: 1,
      height: 1,
      tiles: [] as string[],
      thumbnail: ''
    })
    seedCache(`maps:${JSON.stringify({})}`, {
      ...emptyMaps,
      maps: [mapRow('AllMaps')],
      total: 1
    })
    seedCache(`maps:${JSON.stringify({ search: 'hit' })}`, {
      ...emptyMaps,
      maps: [mapRow('SearchHit')],
      total: 1
    })

    const getMaps = vi.fn(async () => ok(emptyMaps))
    const api = {
      data: { getMaps },
      settings: { get: vi.fn(), update: vi.fn(), selectConfigPath: vi.fn(), getConfigSummary: vi.fn() }
    } as unknown as DdnetxApi
    const wrapper = await mountPage(MapsPage, '/maps', api)

    // 无筛选时读取的是全量缓存，绝不能把 "maps:搜索词" 的缓存当成全量数据展示。
    expect(wrapper.text()).toContain('AllMaps')
    expect(wrapper.text()).not.toContain('SearchHit')

    await wrapper.findAll('button').find((item) => item.text().includes('搜索'))!.trigger('click')
    await vi.waitFor(() => expect(getMaps).toHaveBeenCalled())

    // 查询条件不同 → 缓存 key 必须不同，互不覆盖。
    const keys = cacheKeys().filter((key) => key.includes('maps:'))
    expect(keys.length).toBeGreaterThanOrEqual(2)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('RankingsPage cache key includes the query', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
  })

  it('keeps per-type ranking caches apart', async () => {
    const teamEntry = {
      rank: 1,
      name: 'TeamOnly',
      region: '',
      points: 10,
      teamPoints: 10,
      personalPoints: 10,
      mapType: 'Race'
    }
    // 上一次会话留下的「团队」榜缓存。
    seedCache(`ranks:${JSON.stringify({ type: 'team' })}`, {
      ...emptyRanks,
      entries: [teamEntry],
      total: 1
    })

    const getRanks = vi.fn(async () => ok(emptyRanks))
    const api = {
      data: { getRanks },
      settings: { get: vi.fn(), update: vi.fn(), selectConfigPath: vi.fn(), getConfigSummary: vi.fn() }
    } as unknown as DdnetxApi
    const wrapper = await mountPage(RankingsPage, '/rankings', api)

    // 默认展示 points 榜，不得把 team 榜的缓存当作自己的数据。
    expect(wrapper.text()).not.toContain('TeamOnly')

    await vi.waitFor(() => expect(getRanks).toHaveBeenCalled())
    const keys = cacheKeys().filter((key) => key.includes('ranks:'))
    // 缓存 key 必须带上类型维度，否则切换排行榜类型会互相污染。
    expect(keys.some((key) => key.includes('"type":"points"'))).toBe(true)
    expect(keys.some((key) => key.includes('"type":"team"'))).toBe(true)
  })
})
