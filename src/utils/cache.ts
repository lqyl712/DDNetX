const CACHE_PREFIX = 'ddnetx:web-cache:'

/**
 * 缓存条目结构版本。
 *
 * 载荷字段会随版本演进（例如 settings 新增字段、presence 新增 complete），
 * 老缓存不能假设仍然同形。版本不一致时直接丢弃并清除，让消费方走正常的
 * 「无缓存」分支，而不是把旧结构当成新类型使用。
 */
export const CACHE_SCHEMA_VERSION = 2

export interface CacheEntry<T> {
  version: number
  value: T
  savedAt: number
}

/** 载荷形状守卫：返回 false 表示缓存内容不可信。 */
export type CacheGuard<T> = (value: unknown) => value is T

function storageKey(key: string): string {
  return `${CACHE_PREFIX}${key}`
}

function removeEntry(key: string): void {
  try {
    window.localStorage.removeItem(storageKey(key))
  } catch {
    // 清理失败不影响调用方，最多下次再校验一次。
  }
}

function isEnvelope(value: unknown): value is { version?: unknown; value: unknown; savedAt: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'value' in value &&
    'savedAt' in value &&
    typeof (value as { savedAt?: unknown }).savedAt === 'number'
  )
}

/**
 * 读取缓存条目。
 *
 * - 条目结构带 `version`：版本不匹配即清除并返回 null。
 * - 旧版直接存载荷：保留读取能力，但视为立即过期（savedAt = 0）。
 * - 提供 `guard` 时校验载荷形状，不匹配即清除并返回 null。
 */
export function readCacheEntry<T>(key: string, guard?: CacheGuard<T>): CacheEntry<T> | null {
  if (typeof window === 'undefined') {
    return null
  }
  let parsed: unknown
  try {
    const raw = window.localStorage.getItem(storageKey(key))
    if (!raw) {
      return null
    }
    parsed = JSON.parse(raw) as unknown
  } catch {
    removeEntry(key)
    return null
  }

  let entry: CacheEntry<T>
  if (isEnvelope(parsed)) {
    if (parsed.version !== undefined && parsed.version !== CACHE_SCHEMA_VERSION) {
      removeEntry(key)
      return null
    }
    entry = {
      version: typeof parsed.version === 'number' ? parsed.version : CACHE_SCHEMA_VERSION,
      value: parsed.value as T,
      savedAt: parsed.savedAt
    }
  } else {
    // 旧版条目：直接把载荷当作 value，并标记为立即过期。
    entry = { version: 0, value: parsed as T, savedAt: 0 }
  }

  if (guard && !guard(entry.value)) {
    removeEntry(key)
    return null
  }
  return entry
}

export function readCache<T>(key: string, guard?: CacheGuard<T>): T | null {
  return readCacheEntry<T>(key, guard)?.value ?? null
}

export function writeCache<T>(key: string, value: T): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    const entry: CacheEntry<T> = {
      version: CACHE_SCHEMA_VERSION,
      value,
      savedAt: Date.now()
    }
    window.localStorage.setItem(storageKey(key), JSON.stringify(entry))
  } catch {
    // 缓存失败不能打断桌面数据流。
  }
}

export function isCacheStale(key: string, ttlMs: number, guard?: CacheGuard<unknown>): boolean {
  const entry = readCacheEntry(key, guard)
  if (!entry) {
    return true
  }
  return Date.now() - entry.savedAt >= ttlMs
}

export function clearCacheNamespace(): void {
  if (typeof window === 'undefined') {
    return
  }
  const keys = Array.from({ length: window.localStorage.length }, (_, index) => {
    return window.localStorage.key(index)
  }).filter((key): key is string => key !== null && key.startsWith(CACHE_PREFIX))

  for (const key of keys) {
    window.localStorage.removeItem(key)
  }
}
