/**
 * player_cache 表的仓储层：**唯一**直接读写这张表的代码。
 *
 * 为什么需要这一层（W2）：
 *   原本 HttpClient 里混着 3 段 SQL（读缓存 / 写缓存 / 清空），
 *   于是「HTTP 传输」和「持久化」两件事在一个类里，任何缓存策略调整
 *   都要动传输层，反之亦然。抽出来后 HttpClient 只剩请求 + 解析，
 *   缓存表的 schema 细节（列名、UPSERT 语法、过期判定）集中在这里。
 *
 * 只做数据访问：不含 TTL 判断、不含单飞、不含 force 语义 —— 那些是 CacheStore 的事。
 */
import type { AppDatabase } from '../Database'

/** player_cache 的一行（列名保持 snake_case，与表结构一致）。 */
export interface PlayerCacheRow extends Record<string, unknown> {
  cache_key: string
  url: string
  etag: string | null
  source: string
  body: string
  updated_at: string
  expires_at: string
}

/** 写入缓存时需要的字段。 */
export interface PlayerCacheEntry {
  url: string
  etag: string | null
  source: string
  body: string
  updatedAt: string
  expiresAt: string
}

export class PlayerCacheRepository {
  constructor(private readonly database: AppDatabase) {}

  get(cacheKey: string): PlayerCacheRow | null {
    return (
      this.database.get<PlayerCacheRow>(
        'SELECT * FROM player_cache WHERE cache_key = ?',
        cacheKey
      ) ?? null
    )
  }

  put(cacheKey: string, entry: PlayerCacheEntry): void {
    this.database.run(
      `INSERT INTO player_cache(cache_key, url, etag, source, body, updated_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         url = excluded.url,
         etag = excluded.etag,
         source = excluded.source,
         body = excluded.body,
         updated_at = excluded.updated_at,
         expires_at = excluded.expires_at`,
      cacheKey,
      entry.url,
      entry.etag,
      entry.source,
      entry.body,
      entry.updatedAt,
      entry.expiresAt
    )
  }

  delete(cacheKey: string): void {
    this.database.run('DELETE FROM player_cache WHERE cache_key = ?', cacheKey)
  }

  /** 清空整张表（设置页的「清理缓存」）。 */
  clear(): void {
    this.database.run('DELETE FROM player_cache')
  }

  /**
   * 删除已过期的缓存行，返回删除行数。
   *
   * 为什么要显式清理：过期行虽然读不到（CacheStore 会判 TTL），但永远不会被删除——
   * 键空间随查询参数膨胀（每个玩家名、每个搜索词都是一个键），长期运行会把
   * 数据库撑大。清理挂在 AppContext 既有的 24h 定时器上，不新建全局定时器。
   */
  purgeExpired(now: Date = new Date()): number {
    const cutoff = now.toISOString()
    const result = this.database.db
      .prepare('DELETE FROM player_cache WHERE expires_at < ?')
      .run(cutoff)
    return Number(result.changes)
  }

  count(): number {
    return Number(
      this.database.get<{ total: number }>('SELECT COUNT(*) AS total FROM player_cache')?.total ?? 0
    )
  }
}
