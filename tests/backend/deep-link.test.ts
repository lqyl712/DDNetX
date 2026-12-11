import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/contracts'

/**
 * deep link 幂等性（W5）。
 *
 * 每次 handleDeepLink 都挂一个 once('did-finish-load') 的话，短时间内连点三个链接
 * 就会挂三个监听器，页面加载完成后同一批事件被重复投递三次——渲染进程会连开
 * 三个详情页。这里用假的 BrowserWindow 锁死「只挂一个监听器、只投递一次」。
 */

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
    getVersion: () => '1.0.6',
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: vi.fn(),
    quit: vi.fn()
  },
  BrowserWindow: class {},
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createFromPath: vi.fn(() => ({})), createEmpty: vi.fn(() => ({})) },
  Notification: class {
    static isSupported(): boolean {
      return false
    }
    on(): void {}
    show(): void {}
  },
  shell: { openExternal: vi.fn(async () => undefined) },
  Tray: class {
    setToolTip(): void {}
    setContextMenu(): void {}
    on(): void {}
    destroy(): void {}
  }
}))

interface FakeWebContents {
  loading: boolean
  isLoading: () => boolean
  send: ReturnType<typeof vi.fn>
  once: ReturnType<typeof vi.fn>
  listeners: Map<string, () => void>
}

function fakeWindow(): { webContents: FakeWebContents; isDestroyed: () => boolean } {
  const listeners = new Map<string, () => void>()
  const webContents: FakeWebContents = {
    loading: false,
    isLoading() {
      return webContents.loading
    },
    send: vi.fn(),
    once: vi.fn((event: string, handler: () => void) => {
      listeners.set(event, handler)
    }),
    listeners
  }
  return { webContents, isDestroyed: () => false }
}

/** 直接注入假窗口：不构造真实 BrowserWindow（preload 路径在测试环境不可解析）。 */
async function buildManager(): Promise<{
  manager: { handleDeepLink: (url: string) => boolean; mainWindow: unknown }
  window: ReturnType<typeof fakeWindow>
}> {
  const { AppPaths } = await import('../../src-electron/services/Paths')
  const { WindowManager } = await import('../../src-electron/services/WindowManager')
  const paths = new AppPaths({ rootDir: '/tmp', userDataPath: '/tmp/data', platform: 'linux' })
  const manager = new WindowManager(paths, { minimizeToTray: false } as never) as unknown as {
    handleDeepLink: (url: string) => boolean
    mainWindow: unknown
    show: () => void
  }
  const window = fakeWindow()
  manager.mainWindow = window
  // show() 会尝试 createMainWindow；测试里只需要 send，替换成空实现。
  manager.show = () => undefined
  return { manager: manager as never, window }
}

describe('WindowManager.handleDeepLink 幂等', () => {
  it('加载中连点多个链接只挂一个监听器，且只投递最新一条', async () => {
    const { manager, window } = await buildManager()
    window.webContents.loading = true

    expect(manager.handleDeepLink('ddnetx://player?name=Alice')).toBe(true)
    expect(manager.handleDeepLink('ddnetx://player?name=Bob')).toBe(true)
    expect(manager.handleDeepLink('ddnetx://server?address=1.2.3.4:8303')).toBe(true)

    // 关键断言：三个链接只挂一个 did-finish-load 监听器。
    expect(window.webContents.once).toHaveBeenCalledTimes(1)
    expect(window.webContents.send).not.toHaveBeenCalled()

    // 页面加载完成 → 只投递一次，内容是最新那条。
    const handler = window.webContents.listeners.get('did-finish-load')
    expect(handler).toBeDefined()
    handler!()

    expect(window.webContents.send).toHaveBeenCalledTimes(1)
    expect(window.webContents.send).toHaveBeenCalledWith(
      IPC.eventDeepLink,
      'ddnetx://server?address=1.2.3.4:8303'
    )
  })

  it('已加载完成时直接投递，不挂监听器', async () => {
    const { manager, window } = await buildManager()
    window.webContents.loading = false

    manager.handleDeepLink('ddnetx://player?name=Carol')

    expect(window.webContents.once).not.toHaveBeenCalled()
    expect(window.webContents.send).toHaveBeenCalledWith(IPC.eventDeepLink, 'ddnetx://player?name=Carol')
  })

  it('非法链接返回 false 且不投递', async () => {
    const { manager, window } = await buildManager()

    expect(manager.handleDeepLink('https://example.com')).toBe(false)
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('上一轮投递完成后，新的一轮仍能正常投递（监听器状态被正确重置）', async () => {
    const { manager, window } = await buildManager()
    window.webContents.loading = true

    manager.handleDeepLink('ddnetx://player?name=Alice')
    window.webContents.listeners.get('did-finish-load')!()
    expect(window.webContents.send).toHaveBeenCalledTimes(1)

    // 第二轮：再次进入加载中状态。
    window.webContents.loading = true
    manager.handleDeepLink('ddnetx://player?name=Bob')
    expect(window.webContents.once).toHaveBeenCalledTimes(2)
    window.webContents.listeners.get('did-finish-load')!()

    expect(window.webContents.send).toHaveBeenCalledTimes(2)
    expect(window.webContents.send).toHaveBeenLastCalledWith(IPC.eventDeepLink, 'ddnetx://player?name=Bob')
  })
})
