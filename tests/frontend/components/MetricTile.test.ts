import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MetricTile from '@/components/common/MetricTile.vue'
import i18n from '@/i18n'

describe('MetricTile', () => {
  it('renders a label, value and rank in the tile variant', () => {
    const wrapper = mount(MetricTile, {
      props: { label: '总积分', value: '1,234', rank: 7 },
      global: { plugins: [i18n] }
    })
    expect(wrapper.text()).toContain('总积分')
    expect(wrapper.text()).toContain('1,234')
    expect(wrapper.text()).toContain('#7')
  })

  it('applies the accent colour and unit in the tile variant', () => {
    const wrapper = mount(MetricTile, {
      props: { label: '在线', value: '12', accent: 'green' },
      global: { plugins: [i18n] }
    })
    expect(wrapper.get('div.mt-1').classes()).toContain('text-[var(--success)]')
  })

  it('renders the inline bar variant with an unranked placeholder', () => {
    const wrapper = mount(MetricTile, {
      props: { variant: 'bar', label: '本周', value: '88', rank: null },
      global: { plugins: [i18n] }
    })
    expect(wrapper.text()).toContain('本周')
    expect(wrapper.text()).toContain('88')
    expect(wrapper.text()).toContain('未上榜')
  })
})
