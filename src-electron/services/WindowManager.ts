import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray
} from 'electron'
import { IPC } from '@shared/contracts'
import type { AppSettings, UpdateState } from '@shared/contracts'
import { Logger } from '../utils/logger'
import { isAllowedRendererNavigation } from '../utils/navigation'
import { buildJoinUrl } from '../utils/protocols'
import { isE2eEnvironment, shouldHideOnWindowClose } from '../utils/windowLifecycle'
import type { AppPaths } from './Paths'

export interface ParsedDeepLink {
  action: 'player' | 'server'
  playerName?: string
  address?: string
}

export function parseDeepLink(rawUrl: string): ParsedDeepLink | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }

  if (url.protocol !== 'ddnetx:') {
    return null
  }

  if (url.hostname === 'player') {
    const playerName = url.searchParams.get('name')?.trim()
    return playerName ? { action: 'player', playerName } : null
  }

  if (url.hostname === 'server') {
    const address = url.searchParams.get('address')?.trim()
    return address ? { action: 'server', address } : null
  }

  return null
}

export class WindowManager {
  private readonly logger = new Logger('WindowManager')
  private mainWindow: BrowserWindow | null = null
  private tray: Tray | null = null
  private quitting = false
  /** 页面加载完成前暂存的 deep link（只保留最新一条，见 handleDeepLink）。 */
  private pendingDeepLink: string | null = null
  /** 是否已经挂过 did-finish-load 监听器（防止重复挂载导致重复投递）。 */
  private deepLinkListenerAttached = false
  private settings: AppSettings
  private startAtLoginListener: ((enabled: boolean) => void | Promise<void>) | null = null
  private updateState: UpdateState | null = null
  /**
   * 托盘菜单里的「在线好友 N」与「检查更新」回调。
   *
   * 都设计成**由 AppContext 注入的 getter / 回调**，而不是让 WindowManager
   * 反向依赖 PresenceService / UpdateService：
   *   - updateTrayMenu() 会被设置变更、更新状态变更等高频路径调用，
   *     菜单里绝不能做「去查一遍在线状态」这种活；
   *   - getter 读的是 PresenceService 已经算好的缓存快照，O(1) 且无 IO。
   * 拿不到（未注入或还没第一帧快照）时对应菜单项直接跳过，不显示假数字。
   */
  private onlineFriendsGetter: (() => number | null) | null = null
  private checkUpdateHandler: (() => void) | null = null

  constructor(
    private readonly paths: AppPaths,
    initialSettings: AppSettings
  ) {
    this.settings = initialSettings
  }

  updateSettings(settings: AppSettings): void {
    this.settings = settings
    this.updateTrayMenu()
  }

  setStartAtLoginListener(listener: ((enabled: boolean) => void | Promise<void>) | null): void {
    this.startAtLoginListener = listener
  }

  /**
   * 注入「当前在线好友数」的读取函数（返回 null 表示暂时不知道）。
   *
   * 必须是**同步、廉价**的读缓存操作：updateTrayMenu() 可能在每次设置变更、
   * 每次更新状态变更时被调用，不能在里面做异步查询。
   */
  setOnlineFriendsGetter(getter: (() => number | null) | null): void {
    this.onlineFriendsGetter = getter
    this.updateTrayMenu()
  }

  /** 注入「检查更新」动作（托盘菜单项点击时调用）。 */
  setCheckUpdateHandler(handler: (() => void) | null): void {
    this.checkUpdateHandler = handler
    this.updateTrayMenu()
  }

  /** 同步更新状态到托盘菜单（有新版本时追加入口）。 */
  updateUpdateMenuItem(state: UpdateState): void {
    this.updateState = state
    this.updateTrayMenu()
  }

  createMainWindow(): BrowserWindow {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      return this.mainWindow
    }

    this.mainWindow = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      frame: false,
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 15, y: 15 },
      backgroundColor: '#101214',
      show: false,
      icon: existsSync(this.paths.iconPath() ?? '') ? this.paths.iconPath() ?? undefined : undefined,
      webPreferences: {
        preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    const rendererBaseUrl = this.rendererBaseUrl()
    this.mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedRendererNavigation(url, rendererBaseUrl)) {
        event.preventDefault()
      }
    })

    this.mainWindow.once('ready-to-show', () => {
      if (!process.argv.includes('--startup')) {
        this.mainWindow?.show()
      }
    })

    this.mainWindow.on('close', (event) => {
      if (
        shouldHideOnWindowClose({
          isE2e: this.isE2e(),
          isQuitting: this.quitting,
          minimizeToTray: this.settings.minimizeToTray
        })
      ) {
        event.preventDefault()
        this.hide()
      }
    })

    this.mainWindow.on('closed', () => {
      this.mainWindow = null
    })

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    if (rendererUrl) {
      void this.mainWindow.loadURL(rendererUrl).catch((error) => {
        this.logger.error('加载渲染进程页面失败', error)
      })
    } else {
      void this.mainWindow
        .loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))
        .catch((error) => {
          this.logger.error('加载渲染进程页面失败', error)
        })
    }

    return this.mainWindow
  }

  /**
   * 创建系统托盘图标。
   *
   * **为什么这里要这么啰嗦**：`nativeImage.createFromPath()` 对不存在的路径、
   * 损坏的 PNG、不支持的格式**一律静默返回空图**，而 `new Tray(emptyImage)`
   * 在 Windows 上**不报错、也不显示图标** —— 用户看到的现象就是「关闭后任务栏
   * 没有托盘图标，应用好像消失了」。这是本项目真实踩过的坑，所以：
   *   1. 主图标不存在或解码为空 → 记 error（带具体路径与存在性）并回退到 icon.png；
   *   2. 回退也失败 → 用空图兜底（仍创建 Tray，保证 hide/quit 逻辑可用）并记 error；
   *   3. 成功时记 info，便于排查「图标被 Windows 收进折叠区」这种非 bug 情况。
   *
   * 注意：必须在 app.whenReady() 之后调用（Electron 要求），调用点在 main.ts。
   */
  createTray(): void {
    if (this.tray) {
      return
    }

    const icon = this.resolveTrayIcon()
    this.tray = new Tray(icon)
    this.tray.setToolTip('DDNetX')
    this.tray.on('double-click', () => this.show())
    this.updateTrayMenu()
    this.logger.info('系统托盘已创建', {
      iconEmpty: icon.isEmpty(),
      // 图标为空时 Windows 不会显示任何东西，把这一点写进日志避免误判为「没创建」。
      note: icon.isEmpty() ? '图标为空，托盘不可见（见上方 error）' : '托盘图标正常'
    })
  }

  /**
   * 解析托盘图标：优先 tray-icon-32.png，失败回退 icon.png，再失败返回空图。
   *
   * 每一步都记录「路径 + 文件是否存在 + 解码后是否为空」，
   * 因为 createFromPath 失败是静默的，不记录就完全无从排查。
   */
  private resolveTrayIcon(): Electron.NativeImage {
    const primaryPath = this.paths.trayIconPath()
    const primary = this.loadIcon(primaryPath)
    if (primary) {
      return primary
    }

    this.logger.error('托盘主图标不可用，回退到 icon.png', {
      path: primaryPath,
      exists: existsSync(primaryPath),
      imagesDir: this.paths.imagesPath()
    })

    const fallbackPath = this.paths.iconPath()
    const fallback = fallbackPath ? this.loadIcon(fallbackPath) : null
    if (fallback) {
      this.logger.warn('已使用回退图标创建托盘', { path: fallbackPath })
      return fallback
    }

    this.logger.error('托盘图标全部不可用，将以空图标创建（任务栏不会显示托盘）', {
      primaryPath,
      primaryExists: existsSync(primaryPath),
      fallbackPath: fallbackPath ?? null,
      fallbackExists: fallbackPath ? existsSync(fallbackPath) : false,
      imagesDir: this.paths.imagesPath()
    })
    return nativeImage.createEmpty()
  }

  /** 加载并校验一个图标文件；不存在或解码为空都返回 null（createFromPath 失败是静默的）。 */
  private loadIcon(filePath: string): Electron.NativeImage | null {
    if (!existsSync(filePath)) {
      return null
    }
    try {
      const image = nativeImage.createFromPath(filePath)
      return image.isEmpty() ? null : image
    } catch (error) {
      this.logger.error('加载托盘图标抛出异常', { path: filePath }, error)
      return null
    }
  }

  updateTrayMenu(): void {
    if (!this.tray) {
      return
    }

    const template: Electron.MenuItemConstructorOptions[] = [
      { label: '显示主窗口', click: () => this.show() },
      { label: '刷新数据', click: () => this.send(IPC.eventRefreshRequest, undefined) }
    ]

    // 在线好友数：只读展示，不打开窗口也能看到关键信息。
    // getter 读的是 presence 已算好的快照，这里不做任何查询；拿不到就整项跳过。
    const onlineCount = this.readOnlineFriends()
    if (onlineCount !== null) {
      template.push({ label: `在线好友 ${onlineCount} 人`, enabled: false })
    }

    const updateLabel = this.updateMenuLabel()
    if (updateLabel) {
      template.push({
        label: updateLabel,
        click: () => this.handleUpdateMenuClick()
      })
    }

    // 「检查更新」独立于「发现新版本」：后者只在有更新时出现，
    // 而用户需要一个随时可用的手动入口（尤其是上一次检查失败之后）。
    if (this.checkUpdateHandler) {
      template.push({
        label: '检查更新',
        click: () => this.triggerCheckUpdate()
      })
    }

    template.push(
      { type: 'separator' },
      {
        label: `开机自启动：${this.isAutoLaunchEnabled() ? '已启用' : '已禁用'}`,
        click: () => {
          void this.toggleAutoLaunch().catch((error) => {
            this.logger.error('切换开机自启动失败', error)
          })
        }
      },
      { label: '退出 DDNetX', click: () => this.quit() }
    )

    this.tray.setContextMenu(Menu.buildFromTemplate(template))
  }

  /** 读在线好友数；未注入或读取出错都返回 null（菜单项直接跳过，不显示假数字）。 */
  private readOnlineFriends(): number | null {
    if (!this.onlineFriendsGetter) {
      return null
    }
    try {
      const value = this.onlineFriendsGetter()
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
    } catch (error) {
      // 托盘菜单构建不能因为一个读数失败而整个崩掉（否则托盘右键无响应）。
      this.logger.warn('读取在线好友数失败，托盘菜单跳过该项', error)
      return null
    }
  }

  /** 触发手动检查更新；异常只记日志，绝不冒泡到托盘点击回调。 */
  private triggerCheckUpdate(): void {
    const handler = this.checkUpdateHandler
    if (!handler) {
      return
    }
    try {
      handler()
    } catch (error) {
      this.logger.error('托盘「检查更新」触发失败', error)
    }
  }

  private updateMenuLabel(): string | null {
    const state = this.updateState
    if (!state || !state.canAutoUpdate) {
      return null
    }
    if (state.status === 'available' && state.latest) {
      return state.latest.version && !state.skipped
        ? `发现新版本 ${state.latest.version}`
        : '检查更新'
    }
    if (state.status === 'downloading') {
      return `正在下载更新 ${state.progress}%`
    }
    if (state.status === 'ready') {
      return '重启并安装更新'
    }
    return '检查更新'
  }

  private handleUpdateMenuClick(): void {
    this.show()
    this.send(IPC.eventRefreshRequest, undefined)
  }

  show(): void {
    const window = this.createMainWindow()
    if (window.isMinimized()) {
      window.restore()
    }
    window.show()
    window.focus()
  }

  hide(): void {
    this.mainWindow?.hide()
  }

  minimize(): void {
    if (this.isE2e()) {
      this.mainWindow?.minimize()
    } else if (this.settings.minimizeToTray) {
      this.hide()
    } else {
      this.mainWindow?.minimize()
    }
  }

  maximize(): void {
    if (!this.mainWindow) {
      return
    }
    if (this.mainWindow.isMaximized()) {
      this.mainWindow.unmaximize()
    } else {
      this.mainWindow.maximize()
    }
  }

  close(): void {
    if (this.isE2e()) {
      this.quitting = true
      app.quit()
      return
    }
    this.mainWindow?.close()
  }

  showNotification(title: string, body: string): void {
    if (this.isE2e()) {
      return
    }
    if (Notification.isSupported()) {
      const notification = new Notification({ title, body, silent: true })
      notification.on('click', () => this.show())
      notification.show()
    }
  }

  send(channel: string, payload: unknown): void {
    this.mainWindow?.webContents.send(channel, payload)
  }

  /**
   * 处理 deep link（ddnetx://...）。
   *
   * 幂等性要求：每次调用都挂一个 once('did-finish-load') 的话，短时间内连点
   * 三个链接就会挂三个监听器，页面加载完成后同一批事件被重复投递三次，
   * 渲染进程会连开三个详情页/服务器页。
   *
   * 做法：同一时刻只保留**一个**待投递监听器（重复调用只替换待投递的 URL），
   * 加载完成后一次性投递。已加载完成时直接投递，不挂监听器。
   */
  handleDeepLink(rawUrl: string): boolean {
    const target = parseDeepLink(rawUrl)
    if (!target) {
      return false
    }

    this.show()
    const webContents = this.mainWindow?.webContents
    if (!webContents) {
      return true
    }
    if (!webContents.isLoading()) {
      this.send(IPC.eventDeepLink, rawUrl)
      return true
    }

    // 加载中：记下最新 URL；监听器只挂一次。
    this.pendingDeepLink = rawUrl
    if (this.deepLinkListenerAttached) {
      return true
    }
    this.deepLinkListenerAttached = true
    webContents.once('did-finish-load', () => {
      this.deepLinkListenerAttached = false
      const pending = this.pendingDeepLink
      this.pendingDeepLink = null
      if (pending) {
        this.send(IPC.eventDeepLink, pending)
      }
    })
    return true
  }

  async openExternal(rawUrl: string): Promise<void> {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:') {
      throw new Error('仅允许打开 HTTPS 链接')
    }
    await shell.openExternal(url.toString())
  }

  async joinServer(addresses: string[], preferred: 'ddnet' | 'steam' | 'auto'): Promise<void> {
    const address = addresses.find(Boolean)
    if (!address) {
      throw new Error('没有可用的服务器地址')
    }

    await shell.openExternal(buildJoinUrl(address, preferred))
  }

  async setStartAtLogin(enabled: boolean): Promise<void> {
    if (this.isE2e()) {
      return
    }

    if (process.platform === 'win32' || process.platform === 'darwin') {
      app.setLoginItemSettings({ openAtLogin: enabled, path: app.getPath('exe') })
    } else {
      const autostartDir = path.join(app.getPath('home'), '.config', 'autostart')
      const autostartPath = path.join(autostartDir, 'ddnetx.desktop')
      const { promises: fs } = await import('node:fs')
      if (enabled) {
        await fs.mkdir(autostartDir, { recursive: true })
        await fs.writeFile(
          autostartPath,
          `[Desktop Entry]\nType=Application\nName=DDNetX\nExec="${app.getPath('exe')}"\nX-GNOME-Autostart-enabled=true\n`,
          'utf8'
        )
      } else {
        await fs.rm(autostartPath, { force: true })
      }
    }
    this.updateTrayMenu()
  }

  isAutoLaunchEnabled(): boolean {
    if (this.isE2e()) {
      return false
    }
    if (process.platform === 'win32' || process.platform === 'darwin') {
      return app.getLoginItemSettings().openAtLogin
    }
    return false
  }

  registerShortcuts(): void {
    globalShortcut.register('CommandOrControl+Shift+D', () => {
      if (this.mainWindow?.isVisible()) {
        this.hide()
      } else {
        this.show()
      }
    })
    globalShortcut.register('CommandOrControl+Shift+R', () => {
      this.send(IPC.eventRefreshRequest, undefined)
    })
  }

  setQuitting(quitting: boolean): void {
    this.quitting = quitting
  }

  destroy(): void {
    globalShortcut.unregisterAll()
    this.tray?.destroy()
    this.tray = null
    this.mainWindow?.destroy()
    this.mainWindow = null
  }

  private quit(): void {
    this.quitting = true
    app.quit()
  }

  private async toggleAutoLaunch(): Promise<void> {
    const enabled = !this.isAutoLaunchEnabled()
    await this.setStartAtLogin(enabled)
    await this.startAtLoginListener?.(enabled)
    this.settings = { ...this.settings, startAtLogin: enabled }
    this.updateTrayMenu()
    this.showNotification('DDNetX 开机自启', enabled ? '已启用' : '已禁用')
  }

  private isE2e(): boolean {
    return isE2eEnvironment()
  }

  private rendererBaseUrl(): string {
    if (process.env.ELECTRON_RENDERER_URL) {
      return process.env.ELECTRON_RENDERER_URL
    }
    return pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).toString()
  }
}
