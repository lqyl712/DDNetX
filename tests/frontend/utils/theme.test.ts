import { afterEach, describe, expect, it } from 'vitest'
import { applyTheme, resolveTheme } from '@/utils/theme'

describe('theme utils', () => {
  afterEach(() => {
    delete document.documentElement.dataset.theme
    document.documentElement.style.colorScheme = ''
  })

  it('applyTheme(dark) writes dark theme attributes', () => {
    applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('resolveTheme(system) currently resolves to dark', () => {
    expect(resolveTheme('system')).toBe('dark')
  })

  it('applyTheme(light) writes light theme attributes', () => {
    applyTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('resolveTheme resolves explicit light and dark settings', () => {
    expect(resolveTheme('light')).toBe('light')
    expect(resolveTheme('dark')).toBe('dark')
  })
})
