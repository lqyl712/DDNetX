import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ActivityHeatmap from '@/components/player/ActivityHeatmap.vue'
import TeeAvatar from '@/components/player/TeeAvatar.vue'
import TeePreview from '@/components/player/TeePreview.vue'
import i18n from '@/i18n'

vi.mock('@/utils/tee-canvas', () => ({
  renderTeeAvatar: vi.fn(async () => ({ width: 8, height: 8 }))
}))

describe('TeeAvatar', () => {
  it('marks the canvas as a labelled image', () => {
    const wrapper = mount(TeeAvatar, {
      props: { skin: { name: 'default' }, size: 32 },
      global: { plugins: [i18n] }
    })
    const canvas = wrapper.get('canvas')
    expect(canvas.attributes('role')).toBe('img')
    expect(canvas.attributes('aria-label')).toBe('Tee 形象')
  })
})

describe('TeePreview', () => {
  it('renders a labelled canvas and the skin name', () => {
    const wrapper = mount(TeePreview, {
      props: { skin: { name: 'cry' } },
      global: { plugins: [i18n] }
    })
    const canvas = wrapper.get('canvas')
    expect(canvas.attributes('role')).toBe('img')
    expect(canvas.attributes('aria-label')).toBe('Tee 形象')
    expect(wrapper.text()).toContain('cry')
  })
})

describe('ActivityHeatmap', () => {
  it('renders a full year of accessible day cells', () => {
    const wrapper = mount(ActivityHeatmap, {
      props: { days: [{ date: '2026-10-08', hoursPlayed: 2.5 }] },
      global: { plugins: [i18n] }
    })
    const cells = wrapper.findAll('[role="img"]')
    expect(cells).toHaveLength(365)
    const labels = cells.map((cell) => cell.attributes('aria-label') ?? '')
    expect(labels.some((label) => label.includes('2026-10-08') && label.includes('2.5'))).toBe(true)
  })
})
