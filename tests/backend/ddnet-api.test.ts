import { describe, expect, it, vi } from 'vitest'
import { DdnetApiService, mapPlayerDetail } from '../../src-electron/services/DdnetApi'
import type { HttpRequestOptions } from '../../src-electron/services/HttpClient'

describe('玩家模糊搜索归一化', () => {
  it('解析 teeworlds.cn 的 {player, top10} 响应并优先镜像', async () => {
    const request = vi.fn(async (_options: HttpRequestOptions) => ({
      data: {
        player: {
          player: 'Alice',
          points: { points: 100, rank: 1 }
        },
        top10: [
          { name: 'Alice', points: 100 },
          { name: 'Alicia', points: 50 }
        ]
      },
      source: 'mirror' as const,
      updatedAt: '2026-01-01T00:00:00.000Z',
      etag: null
    }))
    const api = new DdnetApiService(
      { request } as never,
      { get: () => ({ dataSourceMode: 'auto', fullPlayerIndexEnabled: false }) } as never,
      { search: vi.fn() } as never
    )

    const result = await api.searchPlayers('Ali')

    expect(result.source).toBe('mirror')
    expect(result.player).toMatchObject({ name: 'Alice', points: 100, rank: 1 })
    expect(result.top10.map((entry) => entry.name)).toEqual(['Alice', 'Alicia'])
    expect(request.mock.calls.at(0)?.at(0)?.attempts.at(0)?.url).toBe(
      'https://teeworlds.cn/api/players?query=ali'
    )
  })

  it('回退官方精确查询时仍返回精确玩家', async () => {
    const request = vi.fn(async (_options: HttpRequestOptions) => ({
      data: {
        player: 'Alice',
        points: { points: 200, rank: 3 },
        team_rank: { points: 4, rank: 8 }
      },
      source: 'official' as const,
      updatedAt: '2026-01-01T00:00:00.000Z',
      etag: null
    }))
    const api = new DdnetApiService(
      { request } as never,
      { get: () => ({ dataSourceMode: 'auto', fullPlayerIndexEnabled: false }) } as never,
      { search: vi.fn() } as never
    )

    const result = await api.searchPlayers('Alice')
    expect(result).toMatchObject({
      source: 'official',
      player: { name: 'Alice', points: 200, rank: 3 }
    })
    expect(result.top10.at(0)?.name).toBe('Alice')
  })
})
function settingsStub(mode = 'auto') {
  return {
    get: () => ({
      dataSourceMode: mode,
      playerRefreshSeconds: 300,
      serverRefreshSeconds: 60,
      mapRefreshSeconds: 3600,
      rankRefreshSeconds: 1800,
      fullPlayerIndexEnabled: false
    })
  }
}

const officialPlayer = {
  player: 'Alice',
  points: { points: 100, rank: 1 },
  types: {
    Novice: {
      points: { points: 30, total: 40, rank: 50 },
      maps: {
        A: { finishes: 1, points: 30 },
        B: { finishes: 0, points: 10 }
      }
    },
    Brutal: {
      points: { points: 20, total: 80, rank: 200 },
      maps: {
        C: { finishes: 1, points: 20 }
      }
    }
  }
}

describe('玩家详情皮肤与类型进度', () => {
  it('解析镜像 {player, skin} 信封并计算类型进度', () => {
    const detail = mapPlayerDetail(
      { player: officialPlayer, skin: { n: 'glow chinese', b: 10, f: 20 } },
      'Alice',
      'official',
      '2026-01-01T00:00:00.000Z'
    )

    expect(detail.name).toBe('Alice')
    expect(detail.points.points).toBe(100)
    expect(detail.skin).toEqual({ name: 'glow chinese', colorBody: 10, colorFeet: 20 })
    expect(detail.typeProgress).toEqual([
      { type: 'Novice', finishes: 1, completed: 1, total: 2, pointsEarned: 30, pointsTotal: 40, rank: 50 },
      { type: 'Brutal', finishes: 1, completed: 1, total: 1, pointsEarned: 20, pointsTotal: 80, rank: 200 }
    ])
  })

  it('auto 模式下用镜像皮肤补齐官方缺失的皮肤', async () => {
    const request = vi.fn(async (options: HttpRequestOptions) => {
      if (options.cacheKey.startsWith('player-skin:')) {
        return {
          data: { player: {}, skin: { n: 'cry', b: 1, f: 2 } },
          source: 'mirror' as const,
          updatedAt: '2026-01-01T00:00:00.000Z',
          etag: null
        }
      }
      return {
        data: officialPlayer,
        source: 'official' as const,
        updatedAt: '2026-01-01T00:00:00.000Z',
        etag: null
      }
    })
    const api = new DdnetApiService(
      { request } as never,
      settingsStub('auto') as never,
      { search: vi.fn() } as never
    )

    const detail = await api.getPlayer('Alice')

    expect(detail.skin).toEqual({ name: 'cry', colorBody: 1, colorFeet: 2 })
    expect(detail.typeProgress).toHaveLength(2)
    expect(request.mock.calls.some(([options]) => options.cacheKey === 'player-skin:alice')).toBe(true)
  })

  it('official 模式不请求镜像皮肤', async () => {
    const request = vi.fn(async (_options: HttpRequestOptions) => ({
      data: officialPlayer,
      source: 'official' as const,
      updatedAt: '2026-01-01T00:00:00.000Z',
      etag: null
    }))
    const api = new DdnetApiService(
      { request } as never,
      settingsStub('official') as never,
      { search: vi.fn() } as never
    )

    const detail = await api.getPlayer('Alice')

    expect(detail.skin).toBeNull()
    expect(request.mock.calls.some(([options]) => options.cacheKey.startsWith('player-skin:'))).toBe(false)
  })

  it('镜像皮肤失败时不影响玩家详情', async () => {
    const request = vi.fn(async (options: HttpRequestOptions) => {
      if (options.cacheKey.startsWith('player-skin:')) {
        throw new Error('mirror offline')
      }
      return {
        data: officialPlayer,
        source: 'official' as const,
        updatedAt: '2026-01-01T00:00:00.000Z',
        etag: null
      }
    })
    const api = new DdnetApiService(
      { request } as never,
      settingsStub('auto') as never,
      { search: vi.fn() } as never
    )

    const detail = await api.getPlayer('Alice')
    expect(detail.name).toBe('Alice')
    expect(detail.skin).toBeNull()
  })

  it('getSkins 返回 name/type/ext 并保留仅有名称的条目', async () => {
    const request = vi.fn(async () => ({
      data: {
        skins: [
          { name: 'default', type: 'normal', imgtype: 'png', url: '/api/skins/default.png' },
          { name: 'cry', type: 'community', imgtype: 'webp' },
          { type: 'normal', imgtype: 'png' }
        ]
      },
      source: 'official' as const,
      updatedAt: '2026-01-01T00:00:00.000Z',
      etag: null
    }))
    const api = new DdnetApiService(
      { request } as never,
      settingsStub('auto') as never,
      { search: vi.fn() } as never
    )

    await expect(api.getSkins()).resolves.toEqual([
      { name: 'default', type: 'normal', ext: 'png' },
      { name: 'cry', type: 'community', ext: 'webp' }
    ])
  })
})

