import type { DdnetxApi, Result } from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDataStore } from '@/stores/data'
import { CACHE_SCHEMA_VERSION } from '@/utils/cache'

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

/**
 * 升级路径回归：旧版本写进 localStorage 的 servers 缓存没有
 * reportedKeys / reportedCount。守卫必须丢弃它（返回 null），
 * 但**不能抛异常**，且 store 要落回干净的「无缓存」初态，
 * 由挂载时的 refreshOverview 走网络拉取。
 */
describe('servers cache upgrade path', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('drops a legacy servers cache that predates the coverage fields', () => {
    const legacyServers = {
      servers: [
        {
          address: '1.1.1.1:8303',
          addresses: ['1.1.1.1:8303'],
          name: 'Legacy',
          location: 'EU:DE',
          gameType: 'DDraceNetwork',
          version: '0.6',
          map: 'Test',
          mapSha256: '',
          maxPlayers: 16,
          maxClients: 16,
          passworded: false,
          requiresLogin: false,
          playerCount: 0,
          clients: [],
          clientsReported: true
        }
      ],
      total: 1,
      updatedAt: '2026-10-08T00:00:00.000Z',
      source: 'official',
      complete: true
      // 故意缺 reportedKeys / reportedCount
    }
    window.localStorage.setItem(
      'ddnetx:web-cache:servers',
      JSON.stringify({ version: CACHE_SCHEMA_VERSION, value: legacyServers, savedAt: Date.now() })
    )

    const data = useDataStore()

    // 缓存被拒绝：不抛异常，store 回到「无缓存」初态而不是半个对象。
    expect(data.servers).toEqual([])
    expect(data.serverTotal).toBe(0)
    expect(data.serverStatus).toBe('idle')
    expect(data.serverError).toBe('')
    // 被拒绝的条目应当已被清除，不会每次启动都再校验一遍。
    expect(window.localStorage.getItem('ddnetx:web-cache:servers')).toBeNull()
  })

  it('keeps a servers cache that carries the coverage fields', () => {
    const current = {
      servers: [
        {
          address: '1.1.1.1:8303',
          addresses: ['1.1.1.1:8303'],
          name: 'Current',
          location: 'EU:DE',
          gameType: 'DDraceNetwork',
          version: '0.6',
          map: 'Test',
          mapSha256: '',
          maxPlayers: 16,
          maxClients: 16,
          passworded: false,
          requiresLogin: false,
          playerCount: 0,
          clients: [],
          clientsReported: true
        }
      ],
      total: 1,
      updatedAt: '2026-10-08T00:00:00.000Z',
      source: 'official',
      complete: true,
      reportedKeys: ['1.1.1.1:8303'],
      reportedCount: 1
    }
    window.localStorage.setItem(
      'ddnetx:web-cache:servers',
      JSON.stringify({ version: CACHE_SCHEMA_VERSION, value: current, savedAt: Date.now() })
    )

    const data = useDataStore()
    expect(data.servers).toHaveLength(1)
    expect(data.servers[0]?.name).toBe('Current')
    // 有缓存时初始状态是 offline（缓存模式），不是 idle。
    expect(data.serverStatus).toBe('offline')
  })

  it('survives a rejected cache and can still refresh from the network', () => {
    window.localStorage.setItem(
      'ddnetx:web-cache:servers',
      JSON.stringify({ version: CACHE_SCHEMA_VERSION, value: { servers: [] }, savedAt: Date.now() })
    )
    window.ddnetx = {
      data: {
        getServers: vi.fn(async () =>
          ok({
            servers: [],
            total: 0,
            updatedAt: '',
            source: 'official',
            complete: true,
            reportedKeys: [],
            reportedCount: 0
          })
        )
      }
    } as unknown as DdnetxApi

    const data = useDataStore()
    expect(data.servers).toEqual([])
    return data.fetchServers().then(() => {
      expect(data.serverStatus).toBe('ready')
    })
  })
})
