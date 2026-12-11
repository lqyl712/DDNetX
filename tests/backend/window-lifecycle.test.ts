import { describe, expect, it } from 'vitest'
import {
  isE2eEnvironment,
  shouldHideOnWindowClose
} from '../../src-electron/utils/windowLifecycle'

describe('窗口关闭生命周期', () => {
  it('DDNETX_E2E=1 或 DDNETX_USER_DATA 均视为 E2E', () => {
    expect(isE2eEnvironment({ DDNETX_E2E: '1' })).toBe(true)
    expect(isE2eEnvironment({ DDNETX_USER_DATA: 'C:/temp/ddnetx' })).toBe(true)
    expect(isE2eEnvironment({})).toBe(false)
  })

  it('E2E close 不隐藏到托盘，真实用户仍保持 close-to-tray', () => {
    expect(
      shouldHideOnWindowClose({
        isE2e: true,
        isQuitting: false,
        minimizeToTray: true
      })
    ).toBe(false)
    expect(
      shouldHideOnWindowClose({
        isE2e: false,
        isQuitting: false,
        minimizeToTray: true
      })
    ).toBe(true)
    expect(
      shouldHideOnWindowClose({
        isE2e: false,
        isQuitting: true,
        minimizeToTray: true
      })
    ).toBe(false)
  })
})
