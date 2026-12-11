import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, useRoute } from 'vue-router'
import i18n from '@/i18n'

/**
 * 复现 App.vue 的 RouterView key 语义。
 *
 * 真实 App.vue 用 `<component :is="Component" :key="route.path" />`；
 * 这里用同样的 key 装配一个最小外壳，验证「query 变化不重挂载」。
 */
const Shell = defineComponent({
  setup() {
    const route = useRoute()
    return () =>
      h(RouterView, null, {
        default: ({ Component }: { Component: unknown }) =>
          h(Component as never, { key: route.path })
      })
  }
})

const mountedCount = { value: 0 }

const Probe = defineComponent({
  setup() {
    mountedCount.value += 1
    return () => h('div', { 'data-testid': 'probe' }, 'probe')
  }
})

let pinia: Pinia

async function mountShell() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/settings', component: Probe }]
  })
  await router.push('/settings?tab=general')
  await router.isReady()
  const wrapper = mount(Shell, {
    global: { plugins: [pinia, i18n, router] }
  })
  return { wrapper, router }
}

describe('RouterView key semantics', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    mountedCount.value = 0
  })

  it('does not remount the page when only the query string changes', async () => {
    const { router } = await mountShell()
    expect(mountedCount.value).toBe(1)

    // 设置页切 Tab 走 router.replace({ query })，fullPath 会变但 path 不变。
    await router.replace({ query: { tab: 'data' } })

    expect(mountedCount.value).toBe(1)
  })
})
