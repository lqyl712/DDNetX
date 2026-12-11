import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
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
