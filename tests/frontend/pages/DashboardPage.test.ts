import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import DashboardPage from '@/pages/DashboardPage.vue'
import i18n from '@/i18n'

let pinia: Pinia

async function mountDashboard() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/dashboard', component: DashboardPage },
      { path: '/watchlist', component: { template: '<div />' } },
      { path: '/online', component: { template: '<div />' } },
      { path: '/players/:name', component: { template: '<div />' } }
    ]
  })
  await router.push('/dashboard')
  await router.isReady()
  return mount(DashboardPage, { global: { plugins: [pinia, i18n, router] } })
}

describe('DashboardPage', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    window.localStorage.clear()
  })

  it('links the watched-online "view all" action to the watchlist page', async () => {
    const wrapper = await mountDashboard()
    const viewAll = wrapper.findAll('a').find((link) => link.text().includes('查看全部'))
    expect(viewAll).toBeTruthy()
    expect(viewAll!.attributes('href')).toBe('/watchlist')
  })
})
