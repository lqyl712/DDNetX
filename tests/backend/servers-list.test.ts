import type { HttpRequestOptions } from '../../src-electron/services/HttpClient'
import { describe, expect, it, vi } from 'vitest'
import { DdnetApiService } from '../../src-electron/services/DdnetApi'

function rawServer(name: string, location: string, address: string, players: number) {
  return {
    addresses: [`tw-0.6+udp://${address}`],
    location,
    info: {
      name,
      map: { name: 'TestMap' },
      game_type: 'DDraceNetwork',
      max_players: 16,
      version: '0.6',
      clients: Array.from({ length: players }, () => ({ is_player: true, name: 'p' }))
    }
  }
}

function createApi(servers: unknown[]) {
  const request = vi.fn(async (_options: HttpRequestOptions) => ({
    data: { servers },
    source: 'official' as const,
    updatedAt: '2026-01-01T00:00:00.000Z',
    etag: null
  }))
  return new DdnetApiService(
    { request } as never,
    {
      get: () => ({
        dataSourceMode: 'official',
        serverRefreshSeconds: 60,
        fullPlayerIndexEnabled: false
      })
    } as never,
    { search: vi.fn() } as never
  )
}

const sample = [
  rawServer('DE Empty', 'EU:DE', '1.1.1.1:8303', 0),
  rawServer('CN Busy', 'AS:CN', '2.2.2.2:8303', 82),
  rawServer('CN Idle', 'AS:CN', '3.3.3.3:8303', 1),
  rawServer('US Busy', 'NA:US', '4.4.4.4:8303', 45)
]

describe('服务器列表排序与分页', () => {
  it('默认按人数降序，热门服务器（含中国服）排到最前', async () => {
    const result = await createApi(sample).getServers()
    expect(result.servers.map((server) => server.name)).toEqual([
      'CN Busy',
      'US Busy',
      'CN Idle',
      'DE Empty'
    ])
    expect(result.total).toBe(4)
  })

  it('默认只返回前 100 台，但 limit 可放开上限', async () => {
    const many = Array.from({ length: 150 }, (_, index) =>
      rawServer(`S${index}`, 'AS:CN', `10.0.0.${index}:8303`, index)
    )
    const api = createApi(many)

    const limited = await api.getServers()
    expect(limited.servers).toHaveLength(100)
    expect(limited.total).toBe(150)
    // 排序后仍按人数降序，最高人数（149）在前
    expect(limited.servers[0]?.name).toBe('S149')

    const all = await api.getServers({ limit: 5000 })
    expect(all.servers).toHaveLength(150)
  })

  it('支持按地区筛选与按名称排序', async () => {
    const api = createApi(sample)
    const byLocation = await api.getServers({ location: 'AS:CN' })
    expect(byLocation.servers.map((server) => server.name)).toEqual(['CN Busy', 'CN Idle'])

    const byName = await api.getServers({ sort: 'name' })
    expect(byName.servers.map((server) => server.name)).toEqual([
      'CN Busy',
      'CN Idle',
      'DE Empty',
      'US Busy'
    ])
  })
})
