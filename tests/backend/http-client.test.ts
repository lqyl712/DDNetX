import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { HttpClient } from '../../src-electron/services/HttpClient'

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.6' }
}))


describe('HTTP 请求头', () => {
  it('声明 accept-encoding: gzip, deflate（master 1.1MB → 186KB）', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ value: 1 }))
    const client = new HttpClient(database, fetchImpl)

    await client.request({
      cacheKey: 'gzip-header',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/servers.json' }],
      parse: 'json' as const,
      retries: 0
    })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined
    const headers = new Headers(init?.headers)
    expect(headers.get('accept-encoding')).toBe('gzip, deflate')
    // undici 会自动解压，业务层仍拿到明文 JSON。
    expect(new Headers(init?.headers).get('accept')).toContain('application/json')
    database.close()
  })

  it('HEAD 请求同样携带 accept-encoding', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('', { status: 200, headers: { etag: '"v2"' } })
    )
    const client = new HttpClient(database, fetchImpl)

    await client.head('https://ddnet.org/players.json')

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined
    expect(init?.method).toBe('HEAD')
    expect(new Headers(init?.headers).get('accept-encoding')).toBe('gzip, deflate')
    database.close()
  })

  it('走 gzip 时不把压缩后的 content-length 当总长度上报进度', async () => {
    const database = new AppDatabase(':memory:')
    const body = 'plain payload'
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body, {
        status: 200,
        headers: {
          'content-encoding': 'gzip',
          'content-length': String(body.length)
        }
      })
    )
    const client = new HttpClient(database, fetchImpl)
    const destination = path.join(os.tmpdir(), `ddnetx-gzip-${Date.now()}.bin`)
    const seen: Array<number | null> = []

    try {
      await client.download('https://ddnet.org/data/players.json', destination, (_current, total) => {
        seen.push(total)
      })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every((total) => total === null)).toBe(true)
    } finally {
      await rm(destination, { force: true }).catch(() => undefined)
      database.close()
    }
  })
})

describe('HTTP 缓存回退', () => {
  it('404 不回退旧缓存', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ value: 1 }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
    const client = new HttpClient(database, fetchImpl)
    const options = {
      cacheKey: 'test',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/test' }],
      parse: 'json' as const,
      retries: 0
    }

    await expect(client.request(options)).resolves.toMatchObject({ data: { value: 1 } })
    await expect(client.request({ ...options, force: true })).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      retryable: false
    })
    database.close()
  })

  it('仅网络错误与 5xx/429 回退旧缓存', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ value: 2 }))
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockRejectedValueOnce(new TypeError('network down'))
    const client = new HttpClient(database, fetchImpl)
    const options = {
      cacheKey: 'retryable',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/retryable' }],
      parse: 'json' as const,
      retries: 0
    }

    await client.request(options)
    await expect(client.request({ ...options, force: true })).resolves.toMatchObject({
      data: { value: 2 },
      source: 'cache'
    })
    await expect(client.request({ ...options, force: true })).resolves.toMatchObject({
      data: { value: 2 },
      source: 'cache'
    })
    database.close()
  })

  it('每次重定向都重新校验白名单', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(redirectResponse('https://info.ddnet.org/info'))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const client = new HttpClient(database, fetchImpl)

    await expect(
      client.request({
        cacheKey: 'redirect-ok',
        attempts: [{ source: 'official', url: 'https://ddnet.org/redirect' }],
        parse: 'json',
        retries: 0
      })
    ).resolves.toMatchObject({ data: { ok: true } })
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://info.ddnet.org/info')
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' })
    database.close()
  })

  it('拒绝重定向到白名单之外', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(redirectResponse('https://evil.example/steal'))
    const client = new HttpClient(database, fetchImpl)

    await expect(
      client.request({
        cacheKey: 'redirect-denied',
        attempts: [{ source: 'official', url: 'https://ddnet.org/redirect' }],
        parse: 'json',
        retries: 0,
        allowStale: false
      })
    ).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    database.close()
  })

  it('TTL 内命中缓存，不再发起网络请求', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ value: 5 }))
    const client = new HttpClient(database, fetchImpl)
    const options = {
      cacheKey: 'ttl',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/ttl' }],
      parse: 'json' as const,
      retries: 0,
      ttlMs: 60_000
    }

    await expect(client.request(options)).resolves.toMatchObject({
      data: { value: 5 },
      source: 'official'
    })
    await expect(client.request(options)).resolves.toMatchObject({
      data: { value: 5 },
      source: 'official'
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    database.close()
  })

  it('force 绕过 TTL 缓存', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ value: 1 }))
      .mockResolvedValueOnce(jsonResponse({ value: 2 }))
    const client = new HttpClient(database, fetchImpl)
    const options = {
      cacheKey: 'force',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/force' }],
      parse: 'json' as const,
      retries: 0,
      ttlMs: 60_000
    }

    await expect(client.request(options)).resolves.toMatchObject({ data: { value: 1 } })
    await expect(client.request({ ...options, force: true })).resolves.toMatchObject({
      data: { value: 2 }
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    database.close()
  })

  it('TTL 过期后重新请求', async () => {
    const database = new AppDatabase(':memory:')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ value: 7 }))
    const client = new HttpClient(database, fetchImpl)
    const options = {
      cacheKey: 'expired',
      attempts: [{ source: 'official' as const, url: 'https://ddnet.org/expired' }],
      parse: 'json' as const,
      retries: 0,
      ttlMs: 0
    }

    await client.request(options)
    await client.request(options)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    database.close()
  })
})

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', etag: '"v1"' }
  })
}

function redirectResponse(location: string): Response {
  return new Response('', {
    status: 302,
    headers: { location }
  })
}
