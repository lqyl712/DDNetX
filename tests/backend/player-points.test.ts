import { describe, expect, it, vi } from 'vitest'
import type { PlayerDetail } from '../../shared/contracts'
import { PlayerPointsService, isUnavailablePoints } from '../../src-electron/services/PlayerPoints'

function detail(
  name: string,
  points: number,
  rank: number | null,
  source: PlayerDetail['source'] = 'official',
  fetchedAt = '2026-01-01T00:00:00.000Z'
): PlayerDetail {
  return {
    name,
    points: { rank, points },
    teamRank: { rank: null, points: 0 },
    personalRank: { rank: null, points: 0 },
    weekly: { rank: null, points: 0 },
    monthly: { rank: null, points: 0 },
    yearly: { rank: null, points: 0 },
    favoriteServer: { server: '' },
    favoritePartners: [],
    lastFinishes: [],
    activity: [],
    hoursPlayedPast365Days: 0,
    mapProgress: [],
    typeProgress: [],
    skin: null,
    fetchedAt,
    source
  }
}

function httpStub(
  cache: Record<string, { body: string; updated_at: string }> = {}
): never {
  return {
    readFreshCache: (key: string) => (cache[key] ? { ...cache[key] } : null)
  } as never
}

function silentLogger(): never {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never
}

describe('PlayerPointsService', () => {
  it('trim + 小写去重，保留首次出现的原始名，并跳过空名', async () => {
    const getPlayer = vi.fn(async (name: string) => detail(name, 100, 1))
    const service = new PlayerPointsService({ getPlayer } as never, httpStub(), silentLogger())

    const result = await service.getPoints(['Alice', 'alice', 'ALICE ', '   ', 'Bob'])

    expect(getPlayer).toHaveBeenCalledTimes(2)
    expect(getPlayer).toHaveBeenNthCalledWith(1, 'Alice')
    expect(getPlayer).toHaveBeenNthCalledWith(2, 'Bob')
    expect(result.map((entry) => entry.name)).toEqual(['Alice', 'Bob'])
    expect(result[0]).toMatchObject({ name: 'Alice', points: 100, rank: 1, source: 'official' })
  })

  it('并发上限为 4', async () => {
    let active = 0
    let maxActive = 0
    const getPlayer = vi.fn(async (name: string) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return detail(name, 10, 1)
    })
    const service = new PlayerPointsService({ getPlayer } as never, httpStub(), silentLogger())
    const names = Array.from({ length: 10 }, (_value, index) => `Player${index}`)

    await service.getPoints(names)

    expect(getPlayer).toHaveBeenCalledTimes(10)
    expect(maxActive).toBe(4)
  })

  it('负数积分哨兵标记为 unavailable', async () => {
    const getPlayer = vi.fn(async (name: string) => detail(name, -1, null))
    const service = new PlayerPointsService({ getPlayer } as never, httpStub(), silentLogger())

    const result = await service.getPoints(['Ghost'])

    expect(result[0]).toMatchObject({ name: 'Ghost', points: -1, rank: null, source: 'unavailable' })
  })

  it('非有限积分（NaN）也降级为 unavailable', async () => {
    const getPlayer = vi.fn(async (name: string) => detail(name, Number.NaN, null))
    const service = new PlayerPointsService({ getPlayer } as never, httpStub(), silentLogger())

    const result = await service.getPoints(['Ghost'])

    expect(result[0]).toMatchObject({ name: 'Ghost', source: 'unavailable' })
  })

  it('单个失败不阻塞其它，失败项降级为 unavailable', async () => {
    const getPlayer = vi.fn(async (name: string) => {
      if (name === 'Bad') {
        throw new Error('boom')
      }
      return detail(name, 50, 2)
    })
    const service = new PlayerPointsService({ getPlayer } as never, httpStub(), silentLogger())

    const result = await service.getPoints(['Alice', 'Bad', 'Bob'])

    expect(result).toHaveLength(3)
    expect(result.find((entry) => entry.name === 'Bad')).toMatchObject({ source: 'unavailable' })
    expect(result.find((entry) => entry.name === 'Alice')).toMatchObject({ points: 50, source: 'official' })
    expect(result.find((entry) => entry.name === 'Bob')).toMatchObject({ points: 50, source: 'official' })
  })

  it('命中 player:<小写名> 缓存时直接复用，不再请求网络', async () => {
    const body = JSON.stringify({ player: 'Alice', points: { points: 500, rank: 2 } })
    const getPlayer = vi.fn(async (name: string) => detail(name, 1, 1))
    const service = new PlayerPointsService(
      { getPlayer } as never,
      httpStub({ 'player:alice': { body, updated_at: '2026-02-02T00:00:00.000Z' } }),
      silentLogger()
    )

    const result = await service.getPoints(['Alice'])

    expect(getPlayer).not.toHaveBeenCalled()
    expect(result[0]).toMatchObject({
      name: 'Alice',
      points: 500,
      rank: 2,
      source: 'cache',
      fetchedAt: '2026-02-02T00:00:00.000Z'
    })
  })
})

describe('isUnavailablePoints', () => {
  it('负数和非有限值判定为不可用，零与非负有限值可用', () => {
    expect(isUnavailablePoints(-1)).toBe(true)
    expect(isUnavailablePoints(Number.NEGATIVE_INFINITY)).toBe(true)
    expect(isUnavailablePoints(Number.NaN)).toBe(true)
    expect(isUnavailablePoints(Number.POSITIVE_INFINITY)).toBe(true)
    expect(isUnavailablePoints(0)).toBe(false)
    expect(isUnavailablePoints(42)).toBe(false)
  })
})
