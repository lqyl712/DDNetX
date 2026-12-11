import { beforeEach, describe, expect, it } from 'vitest'
import {
  CACHE_SCHEMA_VERSION,
  isCacheStale,
  readCache,
  readCacheEntry,
  writeCache
} from '@/utils/cache'
import { isAppSettings } from '@/utils/cache-guards'

describe('web cache', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('round-trips values with a saved timestamp and schema version', () => {
    writeCache('profile', { name: 'Tester', points: 42 })

    expect(readCache<{ name: string }>('profile')).toEqual({ name: 'Tester', points: 42 })
    expect(readCacheEntry('profile')?.savedAt).toBeGreaterThan(0)
    expect(readCacheEntry('profile')?.version).toBe(CACHE_SCHEMA_VERSION)
  })

  it('reads legacy payloads without an envelope as immediately stale', () => {
    window.localStorage.setItem('ddnetx:web-cache:legacy', JSON.stringify([1, 2, 3]))

    expect(readCache<number[]>('legacy')).toEqual([1, 2, 3])
    expect(readCacheEntry('legacy')?.savedAt).toBe(0)
    expect(isCacheStale('legacy', 60_000)).toBe(true)
  })

  it('reports freshness against the ttl', () => {
    writeCache('fresh', 42)

    expect(isCacheStale('fresh', 60_000)).toBe(false)
    expect(isCacheStale('fresh', 0)).toBe(true)
    expect(isCacheStale('missing', 60_000)).toBe(true)
  })

  it('returns null for malformed payloads', () => {
    window.localStorage.setItem('ddnetx:web-cache:broken', '{not json')

    expect(readCache('broken')).toBeNull()
    expect(isCacheStale('broken', 60_000)).toBe(true)
  })

  it('drops entries written by an older schema version', () => {
    window.localStorage.setItem(
      'ddnetx:web-cache:settings',
      JSON.stringify({ version: CACHE_SCHEMA_VERSION - 1, value: { stale: true }, savedAt: Date.now() })
    )

    expect(readCache('settings')).toBeNull()
    // 版本不匹配的条目必须被清除，而不是留在 localStorage 里反复解析。
    expect(window.localStorage.getItem('ddnetx:web-cache:settings')).toBeNull()
  })

  it('drops entries whose payload fails the shape guard', () => {
    // 升级后字段改名：缓存仍是旧结构，直接使用会让渲染首帧抛错白屏。
    writeCache('settings', { version: 1, identity: null })

    expect(readCache('settings', isAppSettings)).toBeNull()
    expect(window.localStorage.getItem('ddnetx:web-cache:settings')).toBeNull()
  })

  it('keeps entries whose payload passes the shape guard', () => {
    const settings = {
      version: 1,
      locale: 'zh-CN',
      theme: 'dark',
      identity: { playerName: 'Tester', clan: 'QA', source: 'manual' },
      watchlistMode: 'independent',
      dataSourceMode: 'auto',
      serverRefreshSeconds: 60,
      playerRefreshSeconds: 300,
      mapRefreshSeconds: 600,
      rankRefreshSeconds: 600,
      presenceRefreshSeconds: 5,
      renameBlacklist: [],
      minimizeToTray: true,
      startAtLogin: false,
      notifications: {
        enabled: true,
        online: true,
        offline: true,
        serverChange: true,
        milestones: true,
        finishes: true,
        quietHoursEnabled: false,
        quietHoursStart: '23:00',
        quietHoursEnd: '08:00'
      },
      fullPlayerIndexEnabled: false,
      historyRetentionDays: 30,
      chatRetentionDays: 7,
      joinPreferred: 'auto',
      autoUpdateEnabled: true
    }
    writeCache('settings', settings)

    expect(readCache('settings', isAppSettings)).toMatchObject({
      identity: { playerName: 'Tester' }
    })
  })

  it('treats a guard-rejected entry as stale', () => {
    writeCache('settings', { version: 1 })

    expect(isCacheStale('settings', 60_000, isAppSettings)).toBe(true)
  })
})
