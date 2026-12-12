import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/contracts'
import { AppPaths } from '../../src-electron/services/Paths'
import {
  UPDATE_REPO,
  UpdateService,
  compareVersions,
  describeCertificateError,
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

  /**
   * 404 的两种成因（仓库坐标错 / 真没发 Release）GitHub **都返回 404**，
   * 无法区分。所以文案必须同时覆盖两种可能，并保留状态码与 URL 便于排障；
   * 不能只写「仓库或 Release 尚不可用」这种让用户无从判断的模糊话。
   */
  it('404 时给出可读错误，且同时说明两种成因并保留状态码与 URL', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 404)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()
    expect(state.status).toBe('error')
    expect(state.error).toContain('未找到发布版本')
    // 两种成因都要出现：仓库不可达 / 尚未发布。
    expect(state.error).toContain('仓库不可达')
    expect(state.error).toContain('尚未发布')
    // 保留原始状态码与实际请求的 URL —— 这是排障时唯一有用的定位信息。
    expect(state.error).toContain('404')
    expect(state.error).toContain('api.github.com')
  })

  /**
   * 仓库坐标回归：曾经写死成不存在的 `ddnetx/DDNetX`，
   * 导致 GitHub 对**所有**用户永久返回 404，更新检查彻底失效。
   * 这条用例把真实坐标钉死，防止再次改错。
   */
  /**
   * TLS 证书拦截的回归（2026-12-12 真实环境实测）。
   *
   * 现象：同一进程里 ddnet.org 正常、api.github.com 报
   * `unable to verify the first certificate`（企业代理装自签 CA）。
   * 用户只看到一句 Node 原始错误，完全不知道该怎么办。
   *
   * 修法两层：① 默认改用 net.fetch（走系统证书存储，已实测 HTTP 200）；
   *            ② 仍然失败时给出可操作的文案 + 发布页链接。
   * **绝不提供「忽略证书校验」开关**——那是安全漏洞。
   */
  it('证书链验证失败时给出可操作说明并附发布页链接', async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error('fetch failed')
      ;(error as { cause?: unknown }).cause = Object.assign(
        new Error('unable to verify the first certificate'),
        { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }
      )
      throw error
    }) as unknown as typeof fetch
    const service = createService(fetchImpl)
    const state = await service.check()

    expect(state.status).toBe('error')
    expect(state.error).toContain('无法验证 GitHub 的 TLS 证书')
    expect(state.error).toContain('代理')
    // 必须给出可执行的绕行方案：用浏览器打开 Release 页面。
    expect(state.error).toContain('https://github.com/lqyl712/DDNetX/releases')
    // 绝不能出现「忽略证书」这类危险建议。
    expect(state.error).not.toContain('忽略证书')
    expect(state.error).not.toContain('NODE_TLS_REJECT_UNAUTHORIZED')
  })

  it('自签证书链（SELF_SIGNED_CERT_IN_CHAIN）同样被识别', () => {
    const error = Object.assign(new Error('fetch failed'), {
      cause: Object.assign(new Error('self signed certificate in certificate chain'), {
        code: 'SELF_SIGNED_CERT_IN_CHAIN'
      })
    })
    const message = describeCertificateError(error)
    expect(message).toContain('无法验证 GitHub 的 TLS 证书')
    expect(message).toContain('https://github.com/lqyl712/DDNetX/releases')
  })

  it('非证书错误不被误判（普通网络错误原样返回）', () => {
    const error = Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })
    expect(describeCertificateError(error)).toBeNull()
  })

  it('证书错误识别不看顶层 code 也能命中（错误信息里含 certificate）', () => {
    const error = new Error('unable to verify the first certificate')
    expect(describeCertificateError(error)).toContain('无法验证 GitHub 的 TLS 证书')
  })

  it('UPDATE_REPO 指向真实仓库 lqyl712/DDNetX', () => {
    expect(UPDATE_REPO.owner).toBe('lqyl712')
    expect(UPDATE_REPO.repo).toBe('DDNetX')
  })

  it('请求 URL 由 UPDATE_REPO 拼出，不硬编码组织名', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(releaseFixture)) as unknown as typeof fetch
    const service = createService(fetchImpl)
    await service.check()
    const requestedUrl = String((fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0])
    expect(requestedUrl).toBe(
      `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`
    )
    expect(requestedUrl).toContain('lqyl712')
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
