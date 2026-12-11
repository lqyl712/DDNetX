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

  createTray(): void {
    if (this.tray) {
      return
    }

    const iconPath = this.paths.trayIconPath()
    const icon = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
    this.tray = new Tray(icon)
    this.tray.setToolTip('DDNetX')
    this.tray.on('double-click', () => this.show())
    this.updateTrayMenu()
  }

  updateTrayMenu(): void {
    if (!this.tray) {
      return
    }

    const template: Electron.MenuItemConstructorOptions[] = [
      { label: '显示主窗口', click: () => this.show() },
      { label: '刷新数据', click: () => this.send(IPC.eventRefreshRequest, undefined) }
    ]

    const updateLabel = this.updateMenuLabel()
    if (updateLabel) {
      template.push({
        label: updateLabel,
        click: () => this.handleUpdateMenuClick()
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
