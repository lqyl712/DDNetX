/**
 * G1/G2/G3 契约缺口验证（M1 阶段 A）
 *
 * 三个缺口来自 M0 实测：
 * - G1：ServerQueryResult 无 complete —— 无法区分「全量可判离线」与「分片只能判未知」
 * - G2：ServerPingResult 的 ping:null 无法区分超时/无响应/协议不符（E2-PROBE 成功率仅 73.5%）
 * - G3：refresh() 写死 force:true —— E1 实测 792 MB/h 流量的直接原因
 *
 * 背景文档：docs/architecture/baseline/E1-BASELINE.md、E2-PROBE.md、M0-tasks.md 第十一节
 */
import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { DdnetApiService } from '../../src-electron/services/DdnetApi'
import { PresenceService } from '../../src-electron/services/Presence'

/** 造一个最小的 servers.json 响应。 */
function serversPayload(count: number) {
  return {
    servers: Array.from({ length: count }, (_, i) => ({
      addresses: [`tw-0.6+udp://10.0.0.${i + 1}:8303`],
      location: 'eu:de',
      info: {
        max_clients: 16,
        max_players: 16,
        name: `server-${i}`,
        map: { name: 'Kobra 4' },
        game_type: 'DDraceNetwork',
        clients: []
      }
    }))
  }
}

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    get: () => ({
      serverRefreshSeconds: 60,
      presenceRefreshSeconds: 5,
      fullPlayerIndexEnabled: false,
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [],
      ...overrides
    })
  }
}

describe('G1 ServerQueryResult.complete', () => {
  it('无过滤、从头取、limit 足够时 complete = true', async () => {
    const http = {
      request: vi.fn(async () => ({
        data: serversPayload(3),
        source: 'official' as const,
        updatedAt: '2026-12-08T00:00:00.000Z',
        etag: null
      }))
    }
    const api = new DdnetApiService(http as never, makeSettings() as never, {} as never)
    const result = await api.getServers({ limit: 100_000 })
    expect(result.complete).toBe(true)
    expect(result.coveredKeys).toBeUndefined()
  })

  it('limit 小于总数时 complete = false 且给出 coveredKeys', async () => {
    const http = {
      request: vi.fn(async () => ({
        data: serversPayload(10),
        source: 'official' as const,
        updatedAt: '2026-12-08T00:00:00.000Z',
        etag: null
      }))
    }
    const api = new DdnetApiService(http as never, makeSettings() as never, {} as never)
    const result = await api.getServers({ limit: 3 })
    expect(result.complete).toBe(false)
    expect(result.coveredKeys).toHaveLength(3)
    expect(result.coveredKeys?.[0]).toMatch(/^10\.0\.0\.1:8303$/)
  })

  it('有过滤条件时 complete = false', async () => {
    const http = {
      request: vi.fn(async () => ({
        data: serversPayload(3),
        source: 'official' as const,
        updatedAt: '2026-12-08T00:00:00.000Z',
        etag: null
      }))
    }
    const api = new DdnetApiService(http as never, makeSettings() as never, {} as never)
    expect((await api.getServers({ location: 'eu:de' })).complete).toBe(false)
    expect((await api.getServers({ onlineOnly: true })).complete).toBe(false)
  })

  it('offset > 0 时 complete = false', async () => {
    const http = {
      request: vi.fn(async () => ({
        data: serversPayload(5),
        source: 'official' as const,
        updatedAt: '2026-12-08T00:00:00.000Z',
        etag: null
      }))
    }
    const api = new DdnetApiService(http as never, makeSettings() as never, {} as never)
    expect((await api.getServers({ offset: 2, limit: 100 })).complete).toBe(false)
  })
})

describe('G2 ServerPingResult.outcome', () => {
  it('六种判定都是合法取值（类型面）', () => {
    const outcomes = ['ok', 'timeout', 'refused', 'unreachable', 'dns-failed', 'protocol-mismatch'] as const
    expect(outcomes).toHaveLength(6)
  })

  it('无法解析的主机名产出 dns-failed 而不是裸 null', async () => {
    const { ServerPingService } = await import('../../src-electron/services/ServerPing')
    const service = new ServerPingService()
    // 用保留域名保证 DNS 失败
    const results = await service.ping(['this-host-must-not-exist.ddnetx.invalid:8303'])
    expect(results).toHaveLength(1)
    expect(results[0].ping).toBeNull()
    expect(results[0].outcome).toBe('dns-failed')
  }, 20_000)

  it('不可达地址产出 timeout（Windows 上 ICMP 不浮现）', async () => {
    const { ServerPingService } = await import('../../src-electron/services/ServerPing')
    const service = new ServerPingService()
    // TEST-NET-1（RFC 5737），保证不可达
    const results = await service.ping(['192.0.2.1:8303'])
    expect(results[0].ping).toBeNull()
    expect(['timeout', 'unreachable']).toContain(results[0].outcome)
  }, 20_000)
})

describe('G3 presence 不再写死 force', () => {
  it('后台 refresh 不传 force，并使用独立 cacheKey 与 presence TTL', async () => {
    const database = new AppDatabase(':memory:')
    const getServers = vi.fn(async () => ({
      servers: [],
      total: 0,
      updatedAt: '2026-12-08T00:00:00.000Z',
      source: 'official' as const,
      complete: true
    }))
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      makeSettings() as never
    )

    await service.refresh()
    expect(getServers).toHaveBeenCalledTimes(1)
    const call = getServers.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>]
    expect(call[0].force).not.toBe(true)
    expect(call[1]).toEqual({ ttlMs: 5000, cacheKey: 'servers:presence' })
    database.close()
  })

  it('手动 refresh({force:true}) 才传 force', async () => {
    const database = new AppDatabase(':memory:')
    const getServers = vi.fn(async () => ({
      servers: [],
      total: 0,
      updatedAt: '2026-12-08T00:00:00.000Z',
      source: 'official' as const,
      complete: true
    }))
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      makeSettings() as never
    )

    await service.refresh({ force: true })
    const call = getServers.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(call[0].force).toBe(true)
    database.close()
  })

  it('TTL 绑定 presenceRefreshSeconds 而不是 serverRefreshSeconds', async () => {
    const database = new AppDatabase(':memory:')
    const getServers = vi.fn(async () => ({
      servers: [],
      total: 0,
      updatedAt: '2026-12-08T00:00:00.000Z',
      source: 'official' as const,
      complete: true
    }))
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      makeSettings({ serverRefreshSeconds: 60, presenceRefreshSeconds: 15 }) as never
    )

    await service.refresh()
    const call = getServers.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>]
    expect(call[1].ttlMs).toBe(15_000)
    database.close()
  })
})