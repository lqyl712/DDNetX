import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import PageState from '@/components/common/PageState.vue'
import i18n from '@/i18n'

describe('PageState', () => {
  it('renders the empty state when no data is available', () => {
    const wrapper = mount(PageState, {
      props: { empty: true },
      global: { plugins: [i18n] }
    })

    expect(wrapper.text()).toContain('暂无数据')
  })

  it('renders a blocking error action and invokes retry when no data exists', async () => {
    const retry = vi.fn()
    const wrapper = mount(PageState, {
      props: { error: '测试错误', retry, hasData: false },
      global: { plugins: [i18n] }
    })

    expect(wrapper.text()).toContain('测试错误')
    await wrapper.get('button').trigger('click')
    expect(retry).toHaveBeenCalledOnce()
  })

  it('keeps cached slot data visible and shows a non-blocking warning', () => {
    const wrapper = mount(PageState, {
      props: { error: '当前显示离线缓存', hasData: true },
      slots: { default: '<div data-testid="cached-data">缓存内容</div>' },
      global: { plugins: [i18n] }
    })

    expect(wrapper.text()).toContain('当前显示离线缓存')
    expect(wrapper.get('[data-testid="cached-data"]').text()).toBe('缓存内容')
  })
})
