import { createHash } from 'node:crypto'
import { net } from 'electron'
import { createWriteStream, existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  UpdateAssetInfo,
  UpdateInstallKind,
  UpdateState,
  UpdateStatus
} from '@shared/contracts'
import { Logger } from '../utils/logger'
import { AppException } from '../utils/result'
import { atomicWriteFile, readTextIfExists } from '../utils/files'
import { launchInstaller } from './UpdateInstaller'
import type { AppPaths } from './Paths'

/**
 * GitHub 仓库坐标：与 package.json 的 homepage/repository 保持一致。
 *
 * 曾经写死成 `ddnetx/DDNetX`（一个并不存在的组织），导致 GitHub API 一律 404，
 * 更新检查对所有用户永久失效，界面上只显示「未找到发布版本」。
 * 真实仓库是 `lqyl712/DDNetX` —— 改这个常量时必须同步 package.json 的三处 URL。
 */
export const UPDATE_REPO = { owner: 'lqyl712', repo: 'DDNetX' } as const

const RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`
/** 人类可访问的发布页；证书被拦截时引导用户用浏览器打开。 */
export const RELEASE_PAGE_URL = `https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases`
function buildUpdaterUserAgent(version: string): string {
  return `DDNetX-Updater/${version}`
}
const CHECK_TIMEOUT_MS = 20_000
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000
/** 更新包最小合理体积，避免把 HTML 错误页当作安装包。 */
const MIN_ASSET_BYTES = 5 * 1024 * 1024

export interface GitHubReleaseAsset {
  name: string
  size: number
  browser_download_url: string
  digest?: string | null
}

export interface GitHubRelease {
  tag_name: string
  name?: string | null
  body?: string | null
  draft?: boolean
  prerelease?: boolean
  published_at?: string | null
  html_url?: string | null
  assets?: GitHubReleaseAsset[]
}

export interface UpdateServiceOptions {
  paths: AppPaths
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  /** 覆盖 GitHub API 地址，仅测试使用。 */
  releaseApiUrl?: string
  /** 覆盖便携模式判定结果，仅测试使用。 */
  portable?: boolean
}

export function stripVersionPrefix(tag: string): string {
  return tag.trim().replace(/^[vV]/, '')
}

/**
 * 语义化版本比较：返回 a>b 为 1、a<b 为 -1、相等为 0。
 * 仅比较数字段，忽略预发布后缀（1.0.6-beta 与 1.0.6 视为同版本）。
 */
export function compareVersions(a: string, b: string): number {
  const left = stripVersionPrefix(a).split(/[+-]/)[0].split('.')
  const right = stripVersionPrefix(b).split(/[+-]/)[0].split('.')
  const length = Math.max(left.length, right.length)

  for (let index = 0; index < length; index += 1) {
    const l = toNumeric(left[index])
    const r = toNumeric(right[index])
    if (l !== r) {
      return l > r ? 1 : -1
    }
  }
  return 0
}

function toNumeric(segment: string | undefined): number {
  const value = Number.parseInt(segment ?? '', 10)
  return Number.isFinite(value) ? value : 0
}

/** 便携版由 electron-builder 注入 PORTABLE_EXECUTABLE_FILE 环境变量。 */
export function detectInstallKind(portable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE)): UpdateInstallKind {
  if (process.platform !== 'win32') {
    return 'unsupported'
  }
  return portable ? 'portable' : 'nsis'
}

/** 从 Release 资源列表中挑出与当前形态匹配的安装包。 */
export function selectAsset(
  assets: GitHubReleaseAsset[],
  installKind: UpdateInstallKind
): GitHubReleaseAsset | null {
  const installers = assets.filter((asset) =>
    /\.(exe|zip|7z)$/i.test(asset.name) && asset.size >= MIN_ASSET_BYTES
  )
  if (installers.length === 0) {
    return null
  }

  if (installKind === 'portable') {
    return (
      installers.find((asset) => /portable/i.test(asset.name)) ??
      installers.find((asset) => !/setup|installer/i.test(asset.name)) ??
      null
    )
  }

  if (installKind === 'nsis') {
    return (
      installers.find((asset) => /setup|installer/i.test(asset.name)) ??
      installers.find((asset) => /nsis/i.test(asset.name)) ??
      null
    )
  }

  return null
}

/** 解析 GitHub 资源摘要，生成可校验的 sha256（部分 CDN 不提供摘要）。 */
export function parseAssetDigest(digest: string | null | undefined): string | null {
  if (!digest) {
    return null
  }
  const match = /^sha256:([a-f0-9]{64})$/i.exec(digest.trim())
  return match ? match[1].toLowerCase() : null
}

interface UpdaterPersistedState {
  skippedVersion: string | null
  checkedAt: string | null
}

interface UpdatePatch {
  status: UpdateStatus
  error: string | null
  progress: number
  transferred: number
  total: number
}

export class UpdateService {
  private readonly logger = new Logger('UpdateService')
  /**
   * 实际用于发请求的实现。
   *
   * 类型放宽成「接受 string | URL | Request」而不是 `typeof fetch`：
   * `net.fetch` 的入参签名是 `string | Request`（不含 URL），与 DOM 的
   * `fetch` 不完全一致，直接用 `typeof fetch` 会编译失败。
   * 本类实际只传字符串 URL，所以放宽后行为不受影响。
   */
  private readonly fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  private readonly installKind: UpdateInstallKind
  private readonly releaseApiUrl: string
  private readonly installerPath: string
  private readonly stateFile: string

  private status: UpdateStatus = 'idle'
  private latest: UpdateAssetInfo | null = null
  private progress = 0
  private transferred = 0
  private total = 0
  private error: string | null = null
  private skippedVersion: string | null = null
  private checkedAt: string | null = null
  private downloadedPath: string | null = null
  private listener: ((state: UpdateState) => void) | null = null
  private inFlightDownload: Promise<UpdateState> | null = null
  private quitHandler: (() => void) | null = null
  private executablePath: string

  constructor(private readonly options: UpdateServiceOptions) {
    // ── 为什么默认用 net.fetch 而不是全局 fetch ────────────────────────
    //
    // 全局 fetch 走 Node 的 undici，**用 Node 自带的 CA 包**校验 TLS。
    // 处在企业代理 / 防火墙做 TLS 拦截的网络里（系统装了自签根证书）时，
    // ddnet.org 可能正常而 GitHub 直接失败，实测报错：
    //   unable to verify the first certificate
    // 于是「更新检查」——用户唯一的升级通道——在这类环境下必然坏掉。
    //
    // `net.fetch` 走 Chromium 的网络栈，使用**操作系统的证书存储**，
    // 能正确处理系统级 CA，并自动复用系统代理设置。这是 Electron 官方
    // 对主进程访问网络的推荐做法。
    //
    // 绝不提供「忽略证书校验」的开关：那会把一次网络故障换成一次远程代码执行风险。
    this.fetchImpl =
      options.fetchImpl ??
      ((input, init) => net.fetch(typeof input === 'string' ? input : input.toString(), init))
    this.installKind = detectInstallKind(options.portable)
    this.releaseApiUrl = options.releaseApiUrl ?? RELEASE_API
    this.installerPath = path.join(options.paths.getUpdatesDir(), 'installer.exe')
    this.stateFile = path.join(options.paths.getUpdatesDir(), 'update-state.json')
    this.executablePath = process.execPath
  }

  async init(): Promise<void> {
    try {
      const raw = await readTextIfExists(this.stateFile)
      if (!raw) {
        return
      }
      const parsed = JSON.parse(raw) as Partial<UpdaterPersistedState>
      if (typeof parsed.skippedVersion === 'string') {
        this.skippedVersion = parsed.skippedVersion
      }
      if (typeof parsed.checkedAt === 'string') {
        this.checkedAt = parsed.checkedAt
      }
    } catch (error) {
      this.logger.warn('读取更新状态缓存失败，已忽略', error)
    }
  }

  setListener(listener: ((state: UpdateState) => void) | null): void {
    this.listener = listener
  }

  getState(): UpdateState {
    return {
      status: this.status,
      currentVersion: this.options.paths.version,
      installKind: this.installKind,
      latest: this.latest,
      progress: Math.round(this.progress),
      transferred: this.transferred,
      total: this.total,
      error: this.error,
      canAutoUpdate: this.installKind !== 'unsupported',
      skipped: this.latest !== null && this.skippedVersion === this.latest.version,
      checkedAt: this.checkedAt
    }
  }

  /** 检查 GitHub Releases 上是否有更高版本。 */
  async check(): Promise<UpdateState> {
    if (this.status === 'downloading' || this.status === 'installing') {
      return this.getState()
    }

    this.patch({ status: 'checking', error: null })
    try {
      const release = await this.fetchLatestRelease()
      const version = stripVersionPrefix(release.tag_name)
      const current = this.options.paths.version

      this.latest = this.toAssetInfo(release, version)
      this.checkedAt = new Date().toISOString()
      await this.persistState()

      if (compareVersions(version, current) > 0) {
        this.patch({ status: 'available', error: null, progress: 0 })
        this.logger.info(`发现新版本 ${version}（当前 ${current}）`)
      } else {
        this.patch({ status: 'not-available', error: null, progress: 0 })
        this.logger.info(`当前已是最新版本 ${current}`)
      }
    } catch (error) {
      const message = this.describeError(error)
      this.patch({ status: 'error', error: message })
      this.logger.warn(`检查更新失败：${message}`)
    }
    return this.getState()
  }

  /** 下载匹配当前安装形态的安装包，并做体积 + SHA256 校验。 */
  async download(): Promise<UpdateState> {
    if (this.inFlightDownload) {
      return this.inFlightDownload
    }

    if (!this.latest || this.status === 'ready') {
      return this.getState()
    }
    if (!this.canDownloadForCurrentKind()) {
      throw new AppException('UPDATE_UNSUPPORTED', '当前安装形态不支持自动下载更新包')
    }

    const pending = this.performDownload()
    this.inFlightDownload = pending
    try {
      return await pending
    } finally {
      this.inFlightDownload = null
    }
  }

  private async performDownload(): Promise<UpdateState> {
    const asset = this.latest
    if (!asset) {
      return this.getState()
    }

    this.patch({ status: 'downloading', error: null, progress: 0, transferred: 0, total: asset.size })
    const temporary = `${this.installerPath}.download`

    try {
      await fs.mkdir(path.dirname(this.installerPath), { recursive: true })
      await fs.rm(temporary, { force: true }).catch(() => undefined)

      const controller = new AbortController()
      const idleTimer = this.createIdleTimer(controller)
      const response = await this.fetchImpl(asset.downloadUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': buildUpdaterUserAgent(this.options.paths.version), Accept: 'application/octet-stream' },
        signal: controller.signal
      })

      if (!response.ok || !response.body) {
        throw new AppException('DOWNLOAD_ERROR', `下载更新包失败：HTTP ${response.status}`, true)
      }

      const headerTotal = Number(response.headers.get('content-length') ?? '')
      const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : asset.size
      this.total = total

      const hash = createHash('sha256')
      let received = 0
      const source = Readable.fromWeb(response.body as never)
      source.on('data', (chunk: Buffer) => {
        received += chunk.length
        hash.update(chunk)
        idleTimer.reset()
        if (received - this.transferred >= 64 * 1024 || received === total) {
          this.transferred = received
          this.progress = total > 0 ? Math.min(100, (received / total) * 100) : 0
          this.emit()
        }
      })

      await pipeline(source, createWriteStream(temporary))
      idleTimer.clear()

      this.transferred = received
      this.progress = 100

      if (received < MIN_ASSET_BYTES) {
        throw new AppException('DOWNLOAD_INVALID', '下载的更新包体积异常，可能不是安装文件', true)
      }
      if (asset.sha256) {
        const actual = hash.digest('hex')
        if (actual !== asset.sha256) {
          throw new AppException('DOWNLOAD_CHECKSUM', '更新包校验失败（SHA256 不匹配）', true)
        }
      }

      await fs.rm(this.installerPath, { force: true }).catch(() => undefined)
      await fs.rename(temporary, this.installerPath)
      this.downloadedPath = this.installerPath
      this.patch({ status: 'ready', error: null, progress: 100 })
      this.logger.info(`更新包已就绪：${this.installerPath}（${received} 字节）`)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      const message = this.describeError(error)
      this.patch({ status: 'error', error: message })
      this.logger.warn(`下载更新包失败：${message}`)
    }
    return this.getState()
  }

  /** 记录被用户跳过的版本。 */
  async skip(version: string): Promise<void> {
    this.skippedVersion = stripVersionPrefix(version)
    await this.persistState()
    this.emit()
  }

  /** 执行安装并退出当前进程（由 UpdateInstaller 完成实际替换）。 */
  async install(): Promise<void> {
    if (this.status === 'installing') {
      return
    }
    const installerPath = this.getDownloadedPath()
    if (!installerPath) {
      throw new AppException('UPDATE_NOT_READY', '更新包尚未下载完成')
    }
    if (this.installKind === 'unsupported') {
      throw new AppException('UPDATE_UNSUPPORTED', '当前平台不支持自动安装更新')
    }

    this.patch({ status: 'installing', error: null })
    const quit = this.quitHandler ?? (() => process.exit(0))
    await launchInstaller({
      installKind: this.installKind,
      installerPath,
      executablePath: this.executablePath,
      updatesDir: this.options.paths.getUpdatesDir(),
      quit
    })
  }

  /** 由宿主注入退出逻辑，避免服务直接依赖 electron。 */
  setQuitHandler(handler: () => void): void {
    this.quitHandler = handler
  }

  setExecutablePath(executablePath: string): void {
    this.executablePath = executablePath
  }

  /** 清除跳过记录并立即重新检查。 */
  async clearSkip(): Promise<UpdateState> {
    this.skippedVersion = null
    await this.persistState()
    this.emit()
    return this.check()
  }

  /** 返回已下载的安装包路径（若存在）。 */
  getDownloadedPath(): string | null {
    return this.downloadedPath && existsSync(this.downloadedPath) ? this.downloadedPath : null
  }

  setStatus(status: UpdateStatus, error: string | null = null): void {
    this.patch({ status, error })
  }

  private createIdleTimer(controller: AbortController): { reset: () => void; clear: () => void } {
    let timer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS)
    return {
      reset: () => {
        clearTimeout(timer)
        timer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS)
      },
      clear: () => clearTimeout(timer)
    }
  }

  private canDownloadForCurrentKind(): boolean {
    if (!this.latest) {
      return false
    }
    return this.latest.downloadUrl.length > 0 && this.installKind !== 'unsupported'
  }

  private async fetchLatestRelease(): Promise<GitHubRelease> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    try {
      const response = await this.fetchImpl(this.releaseApiUrl, {
        headers: { 'User-Agent': buildUpdaterUserAgent(this.options.paths.version), Accept: 'application/vnd.github+json' },
        signal: controller.signal
      })
      if (response.status === 404) {
        // GitHub 对「仓库不存在」与「仓库存在但没有 Release」**都返回 404**，
        // 响应体里也没有可依赖的区分字段（未认证时更少）。所以这里不假装能区分，
        // 只把两种可能都写进文案，并保留原始状态码便于排障。
        // 真正的定位手段是核对 UPDATE_REPO 与 package.json 的 repository.url 是否一致。
        throw new AppException(
          'RELEASE_NOT_FOUND',
          `未找到发布版本（仓库不可达或尚未发布 Release）：HTTP 404 ${this.releaseApiUrl}`,
          false
        )
      }
      if (!response.ok) {
        throw new AppException('HTTP_ERROR', `HTTP ${response.status}`, response.status >= 500)
      }
      const release = (await response.json()) as GitHubRelease
      if (release.draft) {
        throw new AppException('RELEASE_NOT_FOUND', '最新发布为草稿，已忽略', false)
      }
      if (!release.tag_name) {
        throw new AppException('RELEASE_INVALID', '发布信息缺少版本号', false)
      }
      return release
    } finally {
      clearTimeout(timer)
    }
  }

  private toAssetInfo(release: GitHubRelease, version: string): UpdateAssetInfo {
    const asset = selectAsset(release.assets ?? [], this.installKind)
    return {
      version,
      notes: (release.body ?? '').trim(),
      publishedAt: release.published_at ?? '',
      size: asset?.size ?? 0,
      sha256: parseAssetDigest(asset?.digest),
      downloadUrl: asset?.browser_download_url ?? '',
      releaseUrl: release.html_url ?? null
    }
  }

  private describeError(error: unknown): string {
    if (error instanceof AppException) {
      return error.message
    }
    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        return '请求超时，请检查网络后重试'
      }
      const certificateError = describeCertificateError(error)
      if (certificateError) {
        return certificateError
      }
      return error.message
    }
    return String(error)
  }

  private patch(patch: Partial<UpdatePatch>): void {
    if (patch.status !== undefined) this.status = patch.status
    if (patch.error !== undefined) this.error = patch.error
    if (patch.progress !== undefined) this.progress = patch.progress
    if (patch.transferred !== undefined) this.transferred = patch.transferred
    if (patch.total !== undefined) this.total = patch.total
    this.emit()
  }

  private emit(): void {
    this.listener?.(this.getState())
  }

  private async persistState(): Promise<void> {
    const payload: UpdaterPersistedState = {
      skippedVersion: this.skippedVersion,
      checkedAt: this.checkedAt
    }
    await atomicWriteFile(this.stateFile, `${JSON.stringify(payload, null, 2)}\n`).catch((error: unknown) => {
      this.logger.warn('写入更新状态缓存失败', error)
    })
  }
}
/**
 * 判断一个错误是否是「TLS 证书链验证失败」，并给出可操作的说明。
 *
 * 为什么需要单独识别：这类失败在 UI 上原本只会显示 Node 的原始错误串
 * `unable to verify the first certificate` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE`，
 * 用户完全无从判断这是「网络坏了」还是「公司代理在拦 HTTPS」，
 * 也不知道该怎么做。实际上这条链路失败时**浏览器往往是好的**，
 * 所以给出的建议是「去 Release 页面用浏览器下载」——那是绕开代理的可行路径。
 *
 * 绝不提供「忽略证书校验」：那会把一次网络故障换成一次远程代码执行风险。
 */
export function describeCertificateError(error: Error): string | null {
  const code = (error as NodeJS.ErrnoException & { cause?: unknown }).code
  // fetch 的底层错误常被包在 cause 里，逐层找 code / message。
  const cause = (error as { cause?: unknown }).cause
  const causeCode =
    cause && typeof cause === 'object' && 'code' in cause
      ? String((cause as { code?: unknown }).code ?? '')
      : ''
  const causeMessage =
    cause && typeof cause === 'object' && 'message' in cause
      ? String((cause as { message?: unknown }).message ?? '')
      : ''

  const haystack = [code, error.message, causeCode, causeMessage]
    .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    .join(' ')
    .toLowerCase()

  const isCertificateFailure =
    haystack.includes('certificate') ||
    haystack.includes('unable_to_verify_leaf_signature') ||
    haystack.includes('self_signed_cert_in_chain') ||
    haystack.includes('unable_to_get_issuer_cert') ||
    haystack.includes('cert_')

  if (!isCertificateFailure) {
    return null
  }

  return [
    '无法验证 GitHub 的 TLS 证书，可能是公司代理或防火墙拦截了 HTTPS。',
    '可以先用浏览器打开发布页面手动下载安装包：',
    RELEASE_PAGE_URL
  ].join('')
}