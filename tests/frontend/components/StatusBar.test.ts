import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import StatusBar from '@/components/layout/StatusBar.vue'
import i18n from '@/i18n'
import { useAppStore } from '@/stores/app'

describe('StatusBar', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('renders a 24-hour clock instead of the platform label', () => {
    const wrapper = mount(StatusBar, { global: { plugins: [i18n] } })
    const text = wrapper.text()
    expect(text).not.toContain('平台')
    expect(text).not.toContain('win32')
    expect(text).toMatch(/([01]\d|2[0-3]):[0-5]\d:[0-5]\d/)
  })

  it('keeps the version chip visible', () => {
    const app = useAppStore()
    app.bootstrapData = { version: '1.2.3' } as typeof app.bootstrapData
    const wrapper = mount(StatusBar, { global: { plugins: [i18n] } })
    expect(wrapper.text()).toMatch(/v\d+\.\d+\.\d+/)
  })

  it('falls back to a placeholder before bootstrap data arrives', () => {
    const wrapper = mount(StatusBar, { global: { plugins: [i18n] } })
    expect(wrapper.text()).toContain('v—')
  })
})
