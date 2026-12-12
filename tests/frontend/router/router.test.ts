import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '@/i18n'
import router from '@/router'
import { useUiStore } from '@/stores/ui'

describe('router', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('resolves the named routes used by the shell', () => {
    expect(router.resolve('/dashboard').name).toBe('dashboard')
    expect(router.resolve('/online').name).toBe('online')
    expect(router.resolve('/servers').name).toBe('servers')
    expect(router.resolve('/settings').name).toBe('settings')
    expect(router.resolve('/players/Alice').name).toBe('player-detail')
    expect(router.resolve('/maps/Test').name).toBe('map-detail')
    expect(router.resolve('/servers/tw-0.6%2Budp%3A%2F%2F1.2.3.4%3A8303').name).toBe(
      'server-detail'
    )
  })

  it('redirects the root path and unknown paths to the friends feed', () => {
    // 首页就是好友动态：'/' 与 catch-all 都必须落到 /history。
    const root = router.resolve('/')
    expect(root.matched[0]?.redirect).toBe('/history')

    const fallback = router.resolve('/definitely-not-a-route')
    expect(fallback.matched[0]?.redirect).toBe('/history')
  })

  it('uses the sidebar label for the dashboard page title', () => {
    // 侧栏第二项是「概览」，标题栏不能还写「首页」——两处必须同源。
    const record = router.resolve('/dashboard').matched[0]
    expect(record?.meta.titleKey).toBe('nav.overviewPage')
    expect(i18n.global.t('nav.overviewPage')).toBe('概览')
    expect(i18n.global.t('dashboard.title')).toBe('概览')
    // nav.dashboard 仍然保留（可能被别处引用），只是不再用于该页标题。
    expect(i18n.global.te('nav.dashboard')).toBe(true)
  })

  it(
    'updates the document title and route token on navigation',
    async () => {
      const ui = useUiStore()
      const before = ui.routeTransitionKey

      await router.push('/online')
      await router.isReady()

      expect(document.title).toContain('与我同服')
      expect(ui.routeTransitionKey).toBeGreaterThan(before)
    },
    30000
  )
})
