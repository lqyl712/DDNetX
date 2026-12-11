import type { PlayerDetail, PlayerPoints } from '@shared/contracts'
import { Logger } from '../utils/logger'
import { mapPlayerDetail, type DdnetApiService } from './DdnetApi'
import type { HttpClient } from './HttpClient'
import { normalizeSearchQuery } from './SourceRouter'

/** 并发抓取上限，避免一次性打爆数据源。 */
const FETCH_CONCURRENCY = 4

/** 数据源以负数或非有限值表示该玩家不可用（未上榜/不存在）。 */
export function isUnavailablePoints(value: number): boolean {
  return !Number.isFinite(value) || value < 0
}

/** 不可用结果占位积分；可用性判定请使用 isUnavailablePoints。 */
const UNAVAILABLE_POINTS_PLACEHOLDER = 0

interface PendingEntry {
  key: string
  displayName: string
}

export class PlayerPointsService {
  private readonly logger: Logger

  constructor(
    private readonly api: DdnetApiService,
    private readonly http: HttpClient,
    logger: Logger = new Logger('PlayerPointsService')
  ) {
    this.logger = logger
  }

  async getPoints(names: string[]): Promise<PlayerPoints[]> {
    const entries = dedupeNames(names)
    const resolved = new Map<string, PlayerPoints>()
    const pending: PendingEntry[] = []

    for (const entry of entries) {
      const cached = this.readCachedDetail(entry)
      if (cached) {
        resolved.set(entry.key, toPlayerPoints(entry.displayName, cached, 'cache'))
      } else {
        pending.push(entry)
      }
    }

    await runWithConcurrency(pending, FETCH_CONCURRENCY, async (entry) => {
      resolved.set(entry.key, await this.fetchPoints(entry))
    })

    return entries.map(
      (entry) =>
        resolved.get(entry.key) ??
        unavailablePoints(entry.displayName, new Date().toISOString())
    )
  }

  private readCachedDetail(entry: PendingEntry): PlayerDetail | null {
    const cached = this.http.readFreshCache(playerCacheKey(entry.displayName))
    if (!cached) {
      return null
    }
    try {
      return mapPlayerDetail(JSON.parse(cached.body) as unknown, entry.displayName, 'cache', cached.updated_at)
    } catch (error) {
      this.logger.warn(`玩家积分缓存解析失败：${entry.displayName}`, error)
      return null
    }
  }

  private async fetchPoints(entry: PendingEntry): Promise<PlayerPoints> {
    try {
      const detail = await this.api.getPlayer(entry.displayName)
      const source: PlayerPoints['source'] = detail.source === 'cache' ? 'cache' : 'official'
      return toPlayerPoints(entry.displayName, detail, source)
    } catch (error) {
      this.logger.warn(`玩家积分获取失败：${entry.displayName}`, error)
      return unavailablePoints(entry.displayName, new Date().toISOString())
    }
  }
}

function dedupeNames(names: string[]): PendingEntry[] {
  const entries: PendingEntry[] = []
  const seen = new Set<string>()

  for (const raw of names) {
    const displayName = raw.trim()
    if (!displayName) {
      continue
    }
    const key = normalizeSearchQuery(displayName)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    entries.push({ key, displayName })
  }

  return entries
}

function playerCacheKey(name: string): string {
  return `player:${normalizeSearchQuery(name)}`
}

function toPlayerPoints(
  name: string,
  detail: PlayerDetail,
  source: PlayerPoints['source']
): PlayerPoints {
  const points = detail.points.points
  return {
    name,
    points,
    rank: detail.points.rank,
    fetchedAt: detail.fetchedAt,
    source: isUnavailablePoints(points) ? 'unavailable' : source
  }
}

function unavailablePoints(name: string, fetchedAt: string): PlayerPoints {
  return {
    name,
    points: UNAVAILABLE_POINTS_PLACEHOLDER,
    rank: null,
    fetchedAt,
    source: 'unavailable'
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0
  const size = Math.max(1, Math.min(limit, items.length))

  const runners = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await worker(items[index])
    }
  })

  await Promise.all(runners)
}
