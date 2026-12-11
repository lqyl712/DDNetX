import type { AppSettings } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import SettingsPage from '@/pages/SettingsPage.vue'
import { useAppStore } from '@/stores/app'
import i18n from '@/i18n'

const settings: AppSettings = {
  version: 1,
  locale: 'zh-CN',
  theme: 'dark',
  identity: { playerName: 'Tester', clan: 'QA', source: 'manual' },
  watchlistMode: 'independent',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 600,
  rankRefreshSeconds: 600,
  presenceRefreshSeconds: 5,
  renameBlacklist: [{ name: 'Axiom', clan: '' }],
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

let pinia: Pinia

async function mountSettings(tab: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/settings', component: SettingsPage }]
  })
  await router.push(`/settings?tab=${tab}`)
  await router.isReady()
  const wrapper = mount(SettingsPage, {
    global: { plugins: [pinia, i18n, router] }
  })
  return wrapper
}

describe('SettingsPage', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
    useAppStore().settings = settings
  })

  afterEach(() => {
    delete (window as { ddnetx?: unknown }).ddnetx
  })

  it('renders the game tab with the default rename blacklist from settings', async () => {
    const wrapper = await mountSettings('game')
    expect(wrapper.text()).toContain('改名检测黑名单')
    expect(wrapper.text()).toContain('在线监测间隔')
    expect(wrapper.text()).toContain('Axiom')
  })

  it('persists blacklist deletion through the settings API after confirmation', async () => {
    const update = vi.fn(async (patch: Partial<AppSettings>) => ({
      ok: true as const,
      data: { ...settings, ...patch }
    }))
    ;(window as { ddnetx?: unknown }).ddnetx = { settings: { update } }

    const wrapper = await mountSettings('game')
    const deleteButton = wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === '删除')
    expect(deleteButton).toBeTruthy()
    await deleteButton!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve))

    expect(document.body.textContent).toContain('确定删除这条黑名单吗？')
    const confirmButton = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '确认'
    )
    expect(confirmButton).toBeTruthy()
    confirmButton!.click()
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][0]).toEqual({ renameBlacklist: [] })
  })

  it('routes a watchlist mode change through the watchlist store', async () => {
    // 直接写进 settings patch 会绕过 setMode()，导致 configPlayers 永远为空。
    const update = vi.fn(async (patch: Partial<AppSettings>) => ({
      ok: true as const,
      data: { ...settings, ...patch }
    }))
    const snapshotConfig = vi.fn(async () => ({ ok: true as const, data: [] }))
    ;(window as { ddnetx?: unknown }).ddnetx = {
      settings: { update },
      watchlist: { snapshotConfig }
    }

    const wrapper = await mountSettings('data')
    const select = wrapper.find('select')
    expect(select.exists()).toBe(true)
    await select.setValue('config')
    const saveButton = wrapper.findAll('button').find((button) => button.text().includes('保存'))
    expect(saveButton).toBeTruthy()
    await saveButton!.trigger('click')
    await vi.waitFor(() => expect(update).toHaveBeenCalled())
    // setMode() 在切到 config 时会拉取配置快照。
    await vi.waitFor(() => expect(snapshotConfig).toHaveBeenCalled())
  })

  it('switches to the data tab from the sidebar', async () => {
    const wrapper = await mountSettings('general')
    const dataButton = wrapper.findAll('nav button').find((button) => button.text().includes('数据'))
    expect(dataButton).toBeTruthy()
    await dataButton!.trigger('click')
    expect(wrapper.text()).toContain('刷新间隔')
    expect(wrapper.text()).toContain('数据来源')
    expect(wrapper.text()).toContain('聊天记录保留（天）')
    expect(wrapper.text()).toContain('默认 7 天')
  })
})
