import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { NotificationService, isQuietHours } from '../../src-electron/services/Notifications'
import { SettingsService } from '../../src-electron/services/Settings'
import type { AppPaths } from '../../src-electron/services/Paths'

describe('通知去重与免打扰', () => {
  it('相同 eventKey 只落库一次', async () => {
    const database = new AppDatabase(':memory:')
    const settings = fakeSettings()
    const notifications = new NotificationService(database, settings)

    expect(
      notifications.create({
        type: 'presence-online',
        eventKey: 'online:1:server-a',
        title: 'Alice 已上线',
        body: 'Alice 正在服务器游玩'
      })
    ).not.toBeNull()
    expect(
      notifications.create({
        type: 'presence-online',
        eventKey: 'online:1:server-a',
        title: 'Alice 已上线',
        body: '重复事件'
      })
    ).toBeNull()
    expect(notifications.list()).toHaveLength(1)
    database.close()
  })

  it('支持跨午夜免打扰时间段', () => {
    const settings = fakeSettings()
    const value = settings.get()
    value.notifications.quietHoursEnabled = true
    value.notifications.quietHoursStart = '23:00'
    value.notifications.quietHoursEnd = '07:00'

    expect(isQuietHours(value, new Date('2026-01-01T23:30:00'))).toBe(true)
    expect(isQuietHours(value, new Date('2026-01-01T06:30:00'))).toBe(true)
    expect(isQuietHours(value, new Date('2026-01-01T12:00:00'))).toBe(false)
  })
})

function fakeSettings(): SettingsService {
  const paths = {
    getSettingsPath: () => ':memory:',
    getBackupDir: () => ':memory:'
  } as AppPaths
  return new SettingsService(paths)
}
