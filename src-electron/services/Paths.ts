import os from 'node:os'
import path from 'node:path'
import { resolveStaticRoot } from '../utils/staticRoot'

export interface AppPathOptions {
  rootDir: string
  userDataPath: string
  configPath?: string | null
  version?: string
  platform?: NodeJS.Platform
  homePath?: string
  isPackaged?: boolean
  resourcesPath?: string
}

/** 读 process.cwd()；理论上不会抛，兜一层以防 imagesPath 在异常环境里崩掉。 */
function safeCwd(): string | undefined {
  try {
    return process.cwd()
  } catch {
    return undefined
  }
}

export class AppPaths {
  readonly rootDir: string
  readonly userDataPath: string
  readonly homePath: string
  readonly platform: NodeJS.Platform
  readonly version: string
  readonly isPackaged: boolean
  readonly resourcesPath: string | undefined
  private configuredConfigPath: string | null

  constructor(options: AppPathOptions) {
    this.rootDir = options.rootDir
    this.userDataPath = options.userDataPath
    this.homePath = options.homePath ?? os.homedir()
    this.platform = options.platform ?? process.platform
    this.version = options.version ?? '0.0.0'
    this.isPackaged = options.isPackaged ?? false
    this.resourcesPath = options.resourcesPath
    this.configuredConfigPath = options.configPath ?? null
  }

  setConfigPath(configPath: string | null): void {
    this.configuredConfigPath = configPath
  }

  getConfigPath(): string | null {
    return this.configuredConfigPath
  }

  getDatabasePath(): string {
    return path.join(this.userDataPath, 'ddnetx.sqlite3')
  }

  getSettingsPath(): string {
    return path.join(this.userDataPath, 'settings.json')
  }

  /**
   * DDNet 客户端的数据目录（%APPDATA%/DDNet）。
   *
   * 与 DDNetX 自己的 userDataPath 是**两个不同的目录**：
   *   - userDataPath：DDNetX 的数据库/设置/日志
   *   - ddnetDataDir：DDNet 客户端的 cfg、日志、缓存
   *
   * 日志管线的 locateLogFile 需要后者，别混用。
   */
  getDdnetDataDir(): string {
    if (this.platform === 'win32') {
      const appData = process.env.APPDATA
      if (appData) {
        return path.join(appData, 'DDNet')
      }
    }
    if (this.platform === 'darwin') {
      return path.join(this.homePath, 'Library', 'Application Support', 'DDNet')
    }
    const xdg = process.env.XDG_DATA_HOME ?? path.join(this.homePath, '.local', 'share')
    return path.join(xdg, 'DDNet')
  }

  /** 结构化 JSON Lines 日志目录（kernel/log-file 的 RotatingFileSink 落盘位置）。 */
  getLogsDir(): string {
    return path.join(this.userDataPath, 'logs')
  }

  getBackupDir(): string {
    return path.join(this.userDataPath, 'backups')
  }

  getIndexFilePath(): string {
    return path.join(this.userDataPath, 'cache', 'players.msgpack')
  }

  getIndexTagPath(): string {
    return path.join(this.userDataPath, 'cache', 'players.msgpack.tag')
  }

  /** 更新包缓存目录（下载的安装包与更新状态）。 */
  getUpdatesDir(): string {
    return path.join(this.userDataPath, 'updates')
  }

  getCandidatesForDDNetConfig(): string[] {
    if (this.configuredConfigPath) {
      return [this.configuredConfigPath]
    }

    if (this.platform === 'win32') {
      // 优先 %APPDATA%：这是 DDNet 实际写配置的位置，也是唯一在
      // 「用户目录被重定向 / 漫游配置 / 企业环境」下仍然正确的位置。
      // 拼接 homePath/AppData/Roaming 只是回退——homePath 来自 os.homedir()，
      // 在部分 Windows 环境下与真实 Roaming 目录并不一致。
      const roaming = process.env.APPDATA
        ? path.join(process.env.APPDATA, 'DDNet', 'settings_ddnet.cfg')
        : path.join(this.homePath, 'AppData', 'Roaming', 'DDNet', 'settings_ddnet.cfg')
      return [roaming, path.join(this.homePath, '.ddnet', 'settings_ddnet.cfg')]
    }

    if (this.platform === 'darwin') {
      return [
        path.join(this.homePath, 'Library', 'Application Support', 'DDNet', 'settings_ddnet.cfg'),
        path.join(this.homePath, '.ddnet', 'settings_ddnet.cfg')
      ]
    }

    return [
      path.join(this.homePath, '.local', 'share', 'DDNet', 'settings_ddnet.cfg'),
      path.join(this.homePath, '.ddnet', 'settings_ddnet.cfg')
    ]
  }

  iconPath(): string | null {
    return path.join(this.imagesPath(), 'icon.png')
  }

  trayIconPath(): string {
    // Windows 托盘标准尺寸为 16/32，使用专用 32px 位图避免缩放模糊；其余平台用 64px 高 DPI 版本。
    return path.join(this.imagesPath(), this.platform === 'win32' ? 'tray-icon-32.png' : 'tray-icon.png')
  }

  imagesPath(): string {
    // 打包态：extraResources 把 images 放在 resources/images，这是关键路径，逻辑不变。
    if (this.isPackaged && this.resourcesPath) {
      return path.join(this.resourcesPath, 'images')
    }
    // 开发态：rootDir 来自 app.getAppPath()，而它**不一定是仓库根** ——
    // 用 `electron out/main/main.cjs` 启动时 appPath 是 out/main，那里没有 images/。
    // 因此这里向上找「包含 images 目录」的那一层。
    // 找不到就原样返回，行为与改动前一致（不引入新的失败模式）。
    return path.join(resolveStaticRoot(this.rootDir, safeCwd()), 'images')
  }
}
