/**
 * HttpClient —— **只负责 HTTP**：请求、重定向白名单校验、重试、解析、下载。
 *
 * 缓存与持久化已全部移出本类（W2）：
 *   - TTL / force / in-flight 去重 → services/cache/CacheStore.ts
 *   - player_cache 的 SQL           → services/cache/PlayerCacheRepository.ts
 * 这样本文件不再 import 任何 SQL 或表名，传输层与存储层可以各自演进。
 *
 * 对外行为保持不变：request() 的返回形状、缓存回退规则（404 不回退、5xx/429/网络错误回退）、
 * 重定向逐跳校验白名单，全部与拆分前逐字一致。
 */
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import { FALLBACK_APP_VERSION, readAppVersion } from '../utils/appVersion'
import { AppException } from '../utils/result'
import { Logger } from '../utils/logger'
import type { AppDatabase } from './Database'
import { CacheStore } from './cache/CacheStore'
import { PlayerCacheRepository, type PlayerCacheRow } from './cache/PlayerCacheRepository'
import { assertAllowedUrl, isNotModified, type SourceAttempt, type RemoteSource } from './SourceRouter'

/** 兼容旧导出的缓存行类型（Diagnostics / 测试可能引用）。 */
export type CacheRow = PlayerCacheRow

export interface FetchResponse<T> {
  data: T
  source: RemoteSource | 'cache'
  updatedAt: string
  etag: string | null
}

export interface HttpRequestOptions {
  cacheKey: string
  attempts: SourceAttempt[]
  parse: 'json' | 'text'
  timeoutMs?: number
  retries?: number
  ttlMs?: number
  allowStale?: boolean
  force?: boolean
}

/**
 * 尽力读取应用版本；任何失败都返回兜底值，绝不抛错。
 *
 * 为什么不用 app.getVersion()：开发态它返回 Electron 版本（实测 40.10.6），
 * 会把错误的客户端版本报给上游。见 utils/appVersion.ts。
 * 这里再包一层 try/catch 是因为 `app` 本身在某些测试环境里是残缺的 mock。
 */
function safeCwd(): string | undefined {
  try {
    return process.cwd()
  } catch {
    return undefined
  }
}

function safeAppVersion(): string {
  try {
    return readAppVersion(app.getAppPath(), safeCwd())
  } catch {
    return FALLBACK_APP_VERSION
  }
}

export class HttpClient {
  private readonly logger = new Logger('HttpClient')
  readonly cache: CacheStore

  /**
   * User-Agent 里的应用版本号。
   *
   * **不能用 app.getVersion()**：开发态它返回的是 Electron 自己的版本
   * （实测 40.10.6 而非 1.2.1），会把错误的客户端版本报给上游服务器。
   * 见 utils/appVersion.ts 的完整说明。
   */
  private readonly appVersion: string

  constructor(
    database: AppDatabase,
    private readonly fetchImpl: typeof fetch = fetch,
    appVersion?: string
  ) {
    this.cache = new CacheStore(new PlayerCacheRepository(database))
    // 惰性 + 兜底：app.getAppPath() 在测试环境的 electron mock 里可能不存在，
    // 构造器绝不该因为「拿不到版本号」而抛错（版本号只影响 User-Agent）。
    this.appVersion = appVersion ?? safeAppVersion()
  }

  async request<T>(options: HttpRequestOptions): Promise<FetchResponse<T>> {
    // 缓存层只搬运原始响应体；解析留给本类（缓存不该知道 body 是 JSON 还是 text）。
    const result = await this.cache.fetch(
      { cacheKey: options.cacheKey, force: options.force, ttlMs: options.ttlMs },
      async ({ cached }) => this.fetchFromSources(options, cached)
    )

    if (result.fromCache) {
      return {
        data: parseBody<T>(result.body, options.parse),
        source: result.source === 'mirror' ? 'mirror' : result.source === 'cache' ? 'cache' : 'official',
        updatedAt: result.updatedAt,
        etag: result.etag
      }
    }

    return {
      data: parseBody<T>(result.body, options.parse),
      source: normalizeSource(result.source),
      updatedAt: result.updatedAt,
      etag: result.etag
    }
  }

  /**
   * 按 attempts 顺序逐个数据源尝试。
   *
   * 返回**原始体 + 写回信息**，不解析 —— 解析在 request() 里统一做，
   * 这样缓存命中与网络命中走同一条解析路径（旧实现是两条，容易漂移）。
   *
   * 全部失败时按规则回退旧缓存（allowStale 默认 true）：
   *   - 404 / 非可重试错误 → 不回退（缓存里是旧数据，返回它等于骗用户）；
   *   - 5xx / 429 / 网络错误 → 回退。
   */
  private async fetchFromSources(
    options: HttpRequestOptions,
    cached: PlayerCacheRow | null
  ): Promise<{
    body: string
    source: string
    updatedAt: string
    etag: string | null
    writeBack: { url: string; etag: string | null; source: string } | null
    fromCache?: boolean
  }> {
    let lastError: unknown = null

    for (const attempt of options.attempts) {
      assertAllowedUrl(attempt.url)

      try {
        const response = await this.fetchWithRetry(attempt.url, {
          timeoutMs: options.timeoutMs ?? 15_000,
          retries: options.retries ?? 2,
          etag: cached?.etag ?? null
        })

        if (isNotModified(response.status) && cached) {
          return {
            body: cached.body,
            source: 'cache',
            updatedAt: cached.updated_at,
            etag: cached.etag,
            // 304：内容没变，不写回；fromCache 标记让上层知道这不是新鲜网络数据。
            writeBack: null,
            fromCache: true
          }
        }

        if (!response.ok) {
          throw new AppException(
            'HTTP_ERROR',
            `HTTP ${response.status} ${response.statusText}`,
            response.status >= 500 || response.status === 429
          )
        }

        const body = await response.text()
        const etag = response.headers.get('etag')
        return {
          body,
          source: attempt.source,
          updatedAt: new Date().toISOString(),
          etag,
          writeBack: { url: attempt.url, etag, source: attempt.source }
        }
      } catch (error) {
        lastError = error
      }
    }

    const canUseStale = options.attempts.length === 0 || canFallbackToStale(lastError)

    if (options.allowStale !== false && canUseStale && cached) {
      return {
        body: cached.body,
        source: 'cache',
        updatedAt: cached.updated_at,
        etag: cached.etag,
        writeBack: null,
        fromCache: true
      }
    }

    if (options.attempts.length === 0) {
      throw new AppException('OFFLINE_CACHE_MISS', '离线模式没有可用缓存', true)
    }

    if (lastError instanceof AppException) {
      throw lastError
    }

    throw new AppException('NETWORK_ERROR', '网络请求失败', true, lastError)
  }

  async download(
    rawUrl: string,
    destination: string,
    onProgress?: (current: number, total: number | null) => void
  ): Promise<{ etag: string | null; bytes: number }> {
    assertAllowedUrl(rawUrl)
    await fs.mkdir(path.dirname(destination), { recursive: true })
    const temporary = `${destination}.download`

    try {
      const response = await this.fetchWithRetry(rawUrl, {
        timeoutMs: 120_000,
        retries: 1,
        etag: null
      })

      if (!response.ok || !response.body) {
        throw new AppException(
          'DOWNLOAD_ERROR',
          `下载失败：HTTP ${response.status}`,
          response.status >= 500
        )
      }

      // 走 gzip 时 content-length 是压缩后的字节数，而 undici 已把 body 解压，
      // 两者不再可比；此时不报告 total，避免进度条超过 100%。
      const compressed = response.headers.get('content-encoding') !== null
      const totalHeader = response.headers.get('content-length')
      const total = !compressed && totalHeader ? Number(totalHeader) : null
      let current = 0
      const source = Readable.fromWeb(response.body as never)
      source.on('data', (chunk: Buffer) => {
        current += chunk.length
        onProgress?.(current, total)
      })

      await pipeline(source, createWriteStream(temporary))
      await fs.rename(temporary, destination)
      return {
        etag: response.headers.get('etag') ?? response.headers.get('last-modified'),
        bytes: current
      }
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  async head(rawUrl: string): Promise<{ etag: string | null; ok: boolean; status: number }> {
    assertAllowedUrl(rawUrl)
    const response = await this.fetchWithRetry(rawUrl, {
      method: 'HEAD',
      timeoutMs: 20_000,
      retries: 1,
      etag: null
    }).catch((error: unknown) => {
      this.logger.warn(`HEAD 请求失败：${rawUrl}`, error)
      return null
    })

    return {
      etag: response?.headers.get('etag') ?? response?.headers.get('last-modified') ?? null,
      ok: response?.ok ?? false,
      status: response?.status ?? 0
    }
  }

  /** 读缓存行（不判 TTL）。保留在门面上是因为 PlayerPoints 等调用方直接用它。 */
  readCache(cacheKey: string): PlayerCacheRow | null {
    return this.cache.read(cacheKey)
  }

  /** 读仍然新鲜的缓存行。 */
  readFreshCache(cacheKey: string): PlayerCacheRow | null {
    return this.cache.readFresh(cacheKey)
  }

  /** 清空缓存（设置页「清理缓存」）。 */
  clearCache(): void {
    this.cache.clear()
  }

  /** 删除过期缓存行（由 AppContext 的保留期定时器调用）。 */
  purgeExpiredCache(now = new Date()): number {
    return this.cache.purgeExpired(now)
  }

  private async fetchWithRetry(
    rawUrl: string,
    options: {
      timeoutMs: number
      retries: number
      etag: string | null
      method?: 'GET' | 'HEAD'
    }
  ): Promise<Response> {
    let lastError: unknown

    for (let attempt = 0; attempt <= options.retries; attempt += 1) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), options.timeoutMs)

      try {
        const headers = new Headers({
          Accept: 'application/json, text/html, application/octet-stream;q=0.8, */*;q=0.5',
          // master 的 servers.json 原始 1.1 MB，gzip 后 186 KB（压缩比 5.9:1）。
          // HTTP 源本就支持压缩，只是此前没声明；undici 会自动解压，业务层拿到的仍是明文。
          'accept-encoding': 'gzip, deflate',
          'User-Agent': `DDNetX/${this.appVersion}`
        })
        if (options.etag) {
          headers.set('If-None-Match', options.etag)
        }

        let currentUrl = rawUrl
        let response: Response | null = null

        for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
          assertAllowedUrl(currentUrl)
          response = await this.fetchImpl(currentUrl, {
            method: options.method ?? 'GET',
            headers,
            redirect: 'manual',
            signal: controller.signal
          })

          if (!isRedirect(response.status)) {
            break
          }

          const location = response.headers.get('location')
          if (!location) {
            break
          }
          if (redirectCount === 5) {
            throw new AppException('TOO_MANY_REDIRECTS', '重定向次数过多')
          }
          currentUrl = new URL(location, currentUrl).toString()
        }

        if (!response) {
          throw new AppException('NETWORK_ERROR', '请求失败', true)
        }

        if (response.status < 500 && response.status !== 429) {
          return response
        }

        lastError = new AppException('HTTP_RETRYABLE', `HTTP ${response.status}`, true)
      } catch (error) {
        lastError = error
      } finally {
        clearTimeout(timer)
      }

      if (attempt < options.retries) {
        await delay(300 * 2 ** attempt)
      }
    }

    throw lastError
  }
}

function normalizeSource(source: string): RemoteSource | 'cache' {
  if (source === 'mirror') {
    return 'mirror'
  }
  if (source === 'cache') {
    return 'cache'
  }
  return 'official'
}

function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status)
}

function parseBody<T>(body: string, parse: 'json' | 'text'): T {
  if (parse === 'text') {
    return body as T
  }

  try {
    return JSON.parse(body) as T
  } catch (error) {
    throw new AppException('INVALID_RESPONSE', '数据源返回了无效 JSON', true, error)
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function canFallbackToStale(error: unknown): boolean {
  if (!error) {
    return false
  }
  if (error instanceof AppException) {
    return error.code === 'HTTP_RETRYABLE'
  }
  return true
}
