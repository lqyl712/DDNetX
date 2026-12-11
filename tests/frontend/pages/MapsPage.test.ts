import type { DdnetxApi, MapQueryResult, Result } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import MapsPage from '@/pages/MapsPage.vue'
import i18n from '@/i18n'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

const emptyResult: MapQueryResult = {
  maps: [],
  total: 0,
  updatedAt: '2026-10-08T00:00:00.000Z',
  source: 'official'
}

let pinia: Pinia

type GetMapsMock = ReturnType<typeof vi.fn<() => Promise<Result<MapQueryResult>>>>

function lastQuery(getMaps: GetMapsMock): { difficulty?: number } {
  const call = getMaps.mock.calls.at(-1) as unknown as [{ difficulty?: number }] | undefined
  return call?.[0] ?? {}
}

async function mountMaps(getMaps: GetMapsMock) {
  const api = {
    data: { getMaps },
    settings: { get: vi.fn(), update: vi.fn(), selectConfigPath: vi.fn(), getConfigSummary: vi.fn() }
  } as unknown as DdnetxApi
  window.ddnetx = api

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/maps', component: MapsPage }]
  })
  await router.push('/maps')
  await router.isReady()

  return mount(MapsPage, { global: { plugins: [pinia, i18n, router] } })
}

describe('MapsPage difficulty filter', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
  })

  it('never sends an empty difficulty string to the backend', async () => {
    // v-model.number 清空输入框会得到 ''，原样下发会被后端 zod（int 1-10）拒绝，
    // 整页会 catch 成「加载失败」并把列表清空。
    const getMaps = vi.fn(async () => ok(emptyResult))
    const wrapper = await mountMaps(getMaps)

    const difficultyInput = wrapper.find('input[type="number"]')
    expect(difficultyInput.exists()).toBe(true)
    expect(difficultyInput.attributes('min')).toBe('1')
    expect(difficultyInput.attributes('max')).toBe('10')

    await difficultyInput.setValue('')
    const searchButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('搜索'))
    expect(searchButton).toBeTruthy()
    await searchButton!.trigger('click')
    await vi.waitFor(() => expect(getMaps).toHaveBeenCalled())

    expect(lastQuery(getMaps).difficulty).toBeUndefined()
  })

  it('drops out-of-range values instead of forwarding them', async () => {
    const getMaps = vi.fn(async () => ok(emptyResult))
    const wrapper = await mountMaps(getMaps)

    const difficultyInput = wrapper.find('input[type="number"]')
    await difficultyInput.setValue('42')
    const searchButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('搜索'))
    await searchButton!.trigger('click')
    await vi.waitFor(() => expect(getMaps).toHaveBeenCalled())

    expect(lastQuery(getMaps).difficulty).toBeUndefined()
  })

  it('forwards a valid difficulty unchanged', async () => {
    const getMaps = vi.fn(async () => ok(emptyResult))
    const wrapper = await mountMaps(getMaps)

    const difficultyInput = wrapper.find('input[type="number"]')
    await difficultyInput.setValue('7')
    const searchButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('搜索'))
    await searchButton!.trigger('click')
    await vi.waitFor(() => expect(getMaps).toHaveBeenCalled())

    expect(lastQuery(getMaps).difficulty).toBe(7)
  })

  it('shows the 1-10 range hint next to the input', async () => {
    const getMaps = vi.fn(async () => ok(emptyResult))
    const wrapper = await mountMaps(getMaps)
    expect(wrapper.text()).toContain('1–10')
  })
})
