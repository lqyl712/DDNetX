/**
 * CacheStore —— 传输层的缓存策略：TTL、force 旁路、in-flight 去重、过期淘汰。
 *
 * 为什么从 HttpClient 抽出来（W2）：
 *   HttpClient 原本同时负责「发请求」和「缓存决策 + 写库」，导致三件事耦合：
 *   1. 单飞键与 force 语义散落在 request() 里，无法单测；
 *   2. 缓存策略的任何调整都要改传输代码；
 *   3. SQL 直接写在传输层（见 PlayerCacheRepository 的注释）。
 *
 * 职责边界（重要）：
 *   本类只处理**原始响应体字符串**与缓存元数据，**不解析** JSON / text。
 *   解析属于传输层（HttpClient），缓存层不该知道 body 长什么样。
 *
 * force 语义（本轮修复的重点）：
 *   in-flight 去重必须区分 force 与非 force。旧实现的 inflight Map 只按 cacheKey 去重，
 *   于是「后台非 force 请求在跑」时用户点刷新，拿到的仍是那个会命中 TTL 缓存的 promise——
 *   用户操作被静默降级成缓存命中，界面看起来刷新了，数据却是旧的。
 *
 *   正确规则：
 *     - 非 force 请求遇到任何 in-flight → 复用（单飞，省流量）；
 *     - force 请求遇到 force in-flight → 复用（已绕过缓存，无需重复拉）；
 *     - force 请求遇到非 force in-flight → 等待其结束，再自己发起一次。
 *
 * 淘汰：
 *   `purgeExpired()` 删除过期行，由 AppContext 的既有保留期定时器调用。
 */
import type { PlayerCacheRow } from './PlayerCacheRepository'
import { PlayerCacheRepository } from './PlayerCacheRepository'

/** 一次取数的结果（原始体 + 缓存元数据）。 */
export interface CacheFetchResult {
  /** 响应体原文；fromCache 时来自缓存行。 */
  body: string
  /** 数据来源：loader 返回的 source，或缓存行里的 source。 */
  source: string
  updatedAt: string
  etag: string | null
  /** true 表示没有发网络请求，直接用了新鲜缓存。 */
  fromCache: boolean
}

/** loader 的产出：数据 + 需要写回缓存的信息（writeBack 为 null 表示不写回，例如 304）。 */
export interface CacheLoadResult {
  body: string
  source: string
  updatedAt: string
  etag: string | null
  /** 非 null 时把 body 写回缓存（网络 200 命中）。 */
  writeBack: { url: string; etag: string | null; source: string } | null
  /** true 表示本次 body 其实来自缓存行（304 命中或回退旧缓存）。 */
  fromCache?: boolean
}

/** loader 收到的上下文：已存在的缓存行（可能已过期），用于条件请求（ETag）。 */
export interface CacheLoadContext {
  cached: PlayerCacheRow | null
}

export type CacheLoader = (context: CacheLoadContext) => Promise<CacheLoadResult>

export interface CacheStoreOptions {
  /** 默认 TTL（毫秒）；单次请求可用 ttlMs 覆盖。 */
  defaultTtlMs?: number
  /** 时间源，默认 Date.now（仅测试注入）。 */
  now?: () => number
}

/** 默认 TTL：5 分钟，与旧 HttpClient 的默认值一致。 */
const DEFAULT_TTL_MS = 5 * 60_000

interface ActiveLoad {
  promise: Promise<CacheFetchResult>
  force: boolean
}

export class CacheStore {
  private readonly inflight = new Map<string, ActiveLoad>()
  private readonly now: () => number

  constructor(
    private readonly repository: PlayerCacheRepository,
    private readonly options: CacheStoreOptions = {}
  ) {
    this.now = options.now ?? Date.now
  }

  /** 是否有某个键的请求在跑（诊断/测试用）。 */
  isInFlight(cacheKey: string): boolean {
    return this.inflight.has(cacheKey)
  }

  /** 直接读缓存（不判 TTL）。 */
  read(cacheKey: string): PlayerCacheRow | null {
    return this.repository.get(cacheKey)
  }

  /** 读「仍然新鲜」的缓存；过期或不存在返回 null。 */
  readFresh(cacheKey: string): PlayerCacheRow | null {
    const row = this.repository.get(cacheKey)
    if (!row) {
      return null
    }
    const expiresAt = Date.parse(row.expires_at)
    if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) {
      return null
    }
    return row
  }

  /**
   * 取数：命中新鲜缓存直接返回缓存体；否则走 loader 并在成功后写回。
   *
   * force=true 跳过「新鲜缓存」读取（但仍会把网络结果写回）。
   */
  async fetch(
    options: { cacheKey: string; force?: boolean; ttlMs?: number },
    load: CacheLoader
  ): Promise<CacheFetchResult> {
    const { cacheKey } = options
    const force = options.force === true

    const active = this.inflight.get(cacheKey)
    if (active) {
      if (!force || active.force) {
        // 单飞：复用已在跑的请求（force 遇到非 force 时不能复用，见文件头注释）。
        return active.promise
      }
      // force 遇到非 force：等它结束（成败都无妨），再自己发起。
      await active.promise.catch(() => undefined)
    }

    const run = this.runLoad(options, load)
    const record: ActiveLoad = { promise: run, force }
    this.inflight.set(cacheKey, record)
    try {
      return await run
    } finally {
      if (this.inflight.get(cacheKey) === record) {
        this.inflight.delete(cacheKey)
      }
    }
  }

  /** 清空缓存表。 */
  clear(): void {
    this.repository.clear()
  }

  /** 删除过期行，返回删除条数。 */
  purgeExpired(now = new Date()): number {
    return this.repository.purgeExpired(now)
  }

  /** 当前缓存行数（诊断/测试用）。 */
  count(): number {
    return this.repository.count()
  }

  private async runLoad(
    options: { cacheKey: string; force?: boolean; ttlMs?: number },
    load: CacheLoader
  ): Promise<CacheFetchResult> {
    const { cacheKey } = options

    if (options.force !== true) {
      const fresh = this.readFresh(cacheKey)
      if (fresh) {
        return {
          body: fresh.body,
          source: fresh.source,
          updatedAt: fresh.updated_at,
          etag: fresh.etag,
          fromCache: true
        }
      }
    }

    const cached = this.repository.get(cacheKey)
    const loaded = await load({ cached })
    if (loaded.writeBack) {
      const ttl = options.ttlMs ?? this.options.defaultTtlMs ?? DEFAULT_TTL_MS
      const updatedAt = new Date(this.now()).toISOString()
      const expiresAt = new Date(this.now() + ttl).toISOString()
      this.repository.put(cacheKey, {
        url: loaded.writeBack.url,
        etag: loaded.writeBack.etag,
        source: loaded.writeBack.source,
        body: loaded.body,
        updatedAt,
        expiresAt
      })
      return {
        body: loaded.body,
        source: loaded.source,
        updatedAt,
        etag: loaded.etag,
        fromCache: false
      }
    }

    // 不写回（304 命中缓存 / 回退旧缓存）：沿用调用方给的 source 与时间戳。
    return {
      body: loaded.body,
      source: loaded.source,
      updatedAt: loaded.updatedAt || cached?.updated_at || new Date(this.now()).toISOString(),
      etag: loaded.etag,
      fromCache: loaded.fromCache === true
    }
  }
}
