import { createHash } from 'node:crypto'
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

/** GitHub 仓库坐标：与 package.json 的 homepage/repository 保持一致。 */
export const UPDATE_REPO = { owner: 'ddnetx', repo: 'DDNetX' } as const

const RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`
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
  fetchImpl?: typeof fetch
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
  private readonly fetchImpl: typeof fetch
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
    this.fetchImpl = options.fetchImpl ?? fetch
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
        throw new AppException('RELEASE_NOT_FOUND', '未找到发布版本（仓库或 Release 尚不可用）', false)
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
