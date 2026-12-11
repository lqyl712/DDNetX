import type { MapDetail, PlayerDetail } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Component } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import MapDetailPage from '@/pages/MapDetailPage.vue'
import PlayerDetailPage from '@/pages/PlayerDetailPage.vue'
import { writeCache } from '@/utils/cache'
import i18n from '@/i18n'

vi.mock('@/utils/tee-canvas', () => ({
  renderTeeAvatar: vi.fn(async () => ({ width: 8, height: 8 }))
}))

const detail: PlayerDetail = {
  name: 'Alice',
  points: { rank: 3, points: 1234 },
  teamRank: { rank: null, points: 10 },
  personalRank: { rank: 5, points: 20 },
  weekly: { rank: 1, points: 100 },
  monthly: { rank: null, points: 0 },
  yearly: { rank: 2, points: 200 },
  favoriteServer: { server: 'DDNet GER' },
  favoritePartners: [{ name: 'Bob', finishes: 5 }],
  lastFinishes: [{ timestamp: 1700000000, map: 'Test', time: 60, country: 'cn', type: 'Novice' }],
  activity: [{ date: '2026-10-08', hoursPlayed: 1 }],
  hoursPlayedPast365Days: 12.5,
  mapProgress: [],
  typeProgress: [{ type: 'novice', finishes: 1, completed: 1, total: 2, pointsEarned: 30, pointsTotal: 40, rank: 50 }],
  skin: { name: 'default' },
  fetchedAt: '2026-10-08T00:00:00.000Z',
  source: 'official'
}

const map: MapDetail = {
  name: 'Test',
  type: 'Novice',
  points: 5,
  difficulty: 2,
  mapper: 'mapper',
  release: 1600000000,
  width: 100,
  height: 100,
  tiles: [],
  thumbnail: '',
  medianTime: 60,
  firstFinish: 1600000000,
  lastFinish: 1700000000,
  finishes: 10,
  finishers: 5,
  biggestTeam: 2,
  ranks: [{ rank: 1, player: 'Alice', time: 60, timestamp: 1700000000, country: 'cn' }],
  teamRanks: [{ rank: 1, players: ['Alice', 'Bob'], time: 70, timestamp: 1700000000, country: 'cn' }],
  maxFinishes: [{ rank: 1, player: 'Alice', num: 3, time: 60 }]
}

let pinia: Pinia

async function mountWithRoute(pattern: string, path: string, component: Component) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: pattern, component },
      { path: '/:pathMatch(.*)*', component }
    ]
  })
  await router.push(path)
  await router.isReady()
  return mount(component, {
    global: { plugins: [pinia, i18n, router] }
  })
}

describe('PlayerDetailPage', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
    writeCache('player:Alice', detail)
  })

  it('renders the map progress list and the resizable recent-finish table', async () => {
    const wrapper = await mountWithRoute('/players/:name', '/players/Alice', PlayerDetailPage)
    expect(wrapper.text()).toContain('Alice')
    expect(wrapper.text()).toContain('总积分')
    // 地图进度面板：精简 <ul> 展示 4 个数字元素
    const items = wrapper.findAll('ul li')
    expect(items.length).toBeGreaterThan(0)
    expect(wrapper.text()).toContain('30/40') // pointsEarned / pointsTotal
    expect(wrapper.text()).toContain('1/2') // completed / total
    // 最近完成表：仍保留可拖拽 colgroup
    expect(wrapper.findAll('.col-resize-handle').length).toBeGreaterThanOrEqual(4)
    expect(wrapper.findAll('colgroup col')[0]?.attributes('style')).toContain('width: 320px')
  })
})

describe('MapDetailPage', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
    writeCache('map:Test', map)
  })

  it('renders the rank table with drag handles', async () => {
    const wrapper = await mountWithRoute('/maps/:name', '/maps/Test', MapDetailPage)
    expect(wrapper.text()).toContain('Test')
    expect(wrapper.findAll('.col-resize-handle').length).toBeGreaterThanOrEqual(4)
    expect(wrapper.findAll('colgroup col')[0]?.attributes('style')).toContain('width: 72px')
  })

  it('does not crash on a map name that contains a literal percent sign', async () => {
    // vue-router 4 已经解码过一次；再 decodeURIComponent 会抛 URIError。
    const percentMap: MapDetail = { ...map, name: '100%', thumbnail: '' }
    writeCache('map:100%', percentMap)
    const wrapper = await mountWithRoute('/maps/:name', '/maps/100%25', MapDetailPage)
    expect(wrapper.text()).toContain('100%')
  })
})

describe('PlayerDetailPage route params', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
  })

  it('does not crash on a player name that contains a literal percent sign', async () => {
    const percentPlayer: PlayerDetail = { ...detail, name: '100%' }
    writeCache('player:100%', percentPlayer)
    const wrapper = await mountWithRoute('/players/:name', '/players/100%25', PlayerDetailPage)
    expect(wrapper.text()).toContain('100%')
  })
})
