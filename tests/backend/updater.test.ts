import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/contracts'
import { AppPaths } from '../../src-electron/services/Paths'
import {
  UpdateService,
  compareVersions,
  detectInstallKind,
  parseAssetDigest,
  selectAsset,
  stripVersionPrefix
} from '../../src-electron/services/Updater'

describe('版本工具函数', () => {
  it('stripVersionPrefix 去掉 v/V 前缀', () => {
    expect(stripVersionPrefix('v1.2.3')).toBe('1.2.3')
    expect(stripVersionPrefix('V1.2.3')).toBe('1.2.3')
    expect(stripVersionPrefix('1.2.3')).toBe('1.2.3')
    expect(stripVersionPrefix('  v1.0.0 ')).toBe('1.0.0')
  })

  it('compareVersions 按数字段比较', () => {
    expect(compareVersions('1.0.5', '1.0.6')).toBe(-1)
    expect(compareVersions('1.0.10', '1.0.9')).toBe(1)
    expect(compareVersions('1.0.5', '1.0.5')).toBe(0)
    expect(compareVersions('v2.0.0', '1.9.9')).toBe(1)
    expect(compareVersions('1.2', '1.2.0')).toBe(0)
  })

  it('parseAssetDigest 只接受 sha256:<64hex>', () => {
    const digest = 'a'.repeat(64)
    expect(parseAssetDigest(`sha256:${digest}`)).toBe(digest)
    expect(parseAssetDigest(`SHA256:${digest.toUpperCase()}`)).toBe(digest)
    expect(parseAssetDigest(null)).toBeNull()
    expect(parseAssetDigest('md5:abc')).toBeNull()
    expect(parseAssetDigest('sha256:short')).toBeNull()
  })
})

describe('detectInstallKind', () => {
  it('便携模式返回 portable', () => {
    expect(detectInstallKind(true)).toBe('portable')
  })

  it('安装模式返回 nsis', () => {
    expect(detectInstallKind(false)).toBe('nsis')
  })
})

describe('selectAsset', () => {
  const big = 20 * 1024 * 1024
  const setup = {
    name: 'DDNetX-1.0.6-x64-setup.exe',
    size: big,
    browser_download_url: 'https://example.com/setup.exe'
  }
  const portable = {
    name: 'DDNetX-1.0.6-x64-portable.exe',
    size: big,
    browser_download_url: 'https://example.com/portable.exe'
  }

  it('nsis 形态优先匹配 setup/installer', () => {
    expect(selectAsset([portable, setup], 'nsis')).toBe(setup)
  })

  it('portable 形态优先匹配 portable', () => {
    expect(selectAsset([setup, portable], 'portable')).toBe(portable)
  })

  it('忽略体积异常的候选（HTML 错误页）', () => {
    const tiny = { name: 'DDNetX-1.0.6-x64-setup.exe', size: 1024, browser_download_url: '' }
    expect(selectAsset([tiny], 'nsis')).toBeNull()
  })

  it('unsupported 形态不返回任何资源', () => {
    expect(selectAsset([setup, portable], 'unsupported')).toBeNull()
  })
})

const releaseFixture = {
  tag_name: 'v1.0.6',
  body: ' 修复若干问题 ',
  published_at: '2026-03-01T00:00:00Z',
  html_url: 'https://github.com/ddnetx/DDNetX/releases/tag/v1.0.6',
  assets: [
    {
      name: 'DDNetX-1.0.6-x64-setup.exe',
      size: 20 * 1024 * 1024,
      browser_download_url: 'https://example.com/setup.exe',
      digest: `sha256:${'a'.repeat(64)}`
    }
  ]
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('UpdateService', () => {
  let dir: string
  let paths: AppPaths


  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ddnetx-updater-'))
    paths = new AppPaths({ rootDir: dir, userDataPath: dir, version: '1.0.5' })


  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  function createService(fetchImpl: typeof fetch, portable = false): UpdateService {
    return new UpdateService({ paths, fetchImpl, portable })
  }

  it('检查到更高版本时进入 available', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(releaseFixture)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()

    expect(state.status).toBe('available')
    expect(state.latest?.version).toBe('1.0.6')
    expect(state.latest?.notes).toBe('修复若干问题')
    expect(state.latest?.sha256).toBe('a'.repeat(64))
    expect(state.latest?.downloadUrl).toBe('https://example.com/setup.exe')
  })

  it('同版本或无更新时进入 not-available', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ...releaseFixture, tag_name: 'v1.0.5' })
    ) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()
    expect(state.status).toBe('not-available')
  })

  it('网络错误时进入 error 且不抛异常', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()
    expect(state.status).toBe('error')
    expect(state.error).toContain('ECONNREFUSED')
  })

  it('404 时给出可读错误', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 404)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()
    expect(state.status).toBe('error')
    expect(state.error).toContain('未找到发布版本')
  })

  it('skip 记录跳过版本并在状态中体现', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(releaseFixture)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    await service.check()
    await service.skip('v1.0.6')
    const state = service.getState()
    expect(state.skipped).toBe(true)

    await service.clearSkip()
    expect(service.getState().skipped).toBe(false)
  })

  it('状态监听器收到每次变更', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(releaseFixture)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const seen: UpdateState[] = []
    service.setListener((state) => seen.push(state))
    await service.check()
    expect(seen.some((s) => s.status === 'checking')).toBe(true)
    expect(seen.at(-1)?.status).toBe('available')
  })

  it('下载时校验 SHA256 并在就绪后返回 ready', async () => {
    const payload = Buffer.alloc(6 * 1024 * 1024, 1)
    const digest = (await import('node:crypto'))
      .createHash('sha256')
      .update(payload)
      .digest('hex')

    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return jsonResponse({
          ...releaseFixture,
          assets: [{ ...releaseFixture.assets[0], digest: `sha256:${digest}` }]
        })
      }
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.length) }
      })
    }) as unknown as typeof fetch

    const service = createService(fetchImpl)
    await service.check()
    const state = await service.download()
    expect(state.status).toBe('ready')
    expect(state.progress).toBe(100)
    expect(service.getDownloadedPath()).not.toBeNull()
  })

  it('SHA256 不匹配时下载失败', async () => {
    const payload = Buffer.alloc(6 * 1024 * 1024, 2)
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return jsonResponse(releaseFixture)
      }
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.length) }
      })
    }) as unknown as typeof fetch

    const service = createService(fetchImpl)
    await service.check()
    const state = await service.download()
    expect(state.status).toBe('error')
    expect(state.error).toContain('校验失败')
  })

  it('未检查前下载是无操作', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(releaseFixture)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.download()
    expect(state.status).toBe('idle')
  })
})
