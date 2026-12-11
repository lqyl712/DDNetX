import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/contracts'

/**
 * IPC 边界的安全校验（W3）。
 *
 * 这两条都是「渲染进程可控输入 → 主进程副作用」的经典面：
 *   - appOpenUserData：shell.openPath 不抛异常，失败返回错误字符串；
 *   - diagnosticsExport：接受任意路径并 mkdir -p + 写文件。
 */

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    removeHandler: (channel: string) => handlers.delete(channel),
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }
  },
  dialog: {
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined })),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
  },
  shell: {
    openPath: vi.fn(async () => ''),
    openExternal: vi.fn(async () => undefined)
  }
}))

/** 只填 handler 真正会读到的字段。 */
function fakeContext(userDataPath: string) {
  return {
    paths: {
      userDataPath,
      version: '1.0.6-test',
      getLogsDir: () => path.join(userDataPath, 'logs'),
      getDatabasePath: () => path.join(userDataPath, 'ddnetx.sqlite3')
    },
    settings: { get: () => ({ theme: 'dark', identity: { playerName: '', clan: '', source: 'manual' } }) },
    windowManager: {
      showNotification: vi.fn(),
      minimize: vi.fn(),
      maximize: vi.fn(),
      close: vi.fn(),
      openExternal: vi.fn(),
      joinServer: vi.fn(),
      setStartAtLogin: vi.fn(),
      updateSettings: vi.fn()
    },
    config: { read: async () => ({ path: '', friends: [], identity: { playerName: '', clan: '' } }), getSummary: () => ({}) },
    serverPing: { ping: vi.fn(async () => []) },
    presence: { snapshot: async () => ({}), refresh: async () => ({}) },
    history: {},
    chatLog: {},
    gameLog: {},
    notifications: {},
    playerIndex: {},
    updater: {},
    api: {},
    playerPoints: {},
    watchlist: {},
    restartBackgroundServices: vi.fn()
  }
}

async function invoke(channel: string, ...args: unknown[]): Promise<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }> {
  const { registerIpcHandlers } = await import('../../src-electron/ipc')
  handlers.clear()
  const userData = path.join(os.tmpdir(), 'ddnetx-ipc-guard-userdata')
  registerIpcHandlers(fakeContext(userData) as never)
  const handler = handlers.get(channel)
  expect(handler, '未注册的通道: ' + channel).toBeDefined()
  // 注册时包了一层 (event, ...args) 的 trace 包装器，测试里传一个假 event。
  return (await handler!({}, ...args)) as {
    ok: boolean
    data?: unknown
    error?: { code: string; message: string }
  }
}

describe('appOpenUserData 错误处理', () => {
  it('shell.openPath 成功时返回空串（契约 Result<string>）', async () => {
    const { shell } = await import('electron')
    vi.mocked(shell.openPath).mockResolvedValueOnce('')
    const result = await invoke(IPC.appOpenUserData)
    expect(result.ok).toBe(true)
    expect(result.data).toBe('')
  })

  it('shell.openPath 返回错误描述时转成失败 Result，而不是伪装成功', async () => {
    const { shell } = await import('electron')
    vi.mocked(shell.openPath).mockResolvedValueOnce('Failed to open path')
    const result = await invoke(IPC.appOpenUserData)
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('OPEN_USER_DATA_FAILED')
    expect(result.error?.message).toContain('Failed to open path')
  })
})

describe('diagnosticsExport 路径白名单', () => {
  it('拒绝 userData 与临时目录之外的任意路径', async () => {
    const forbidden =
      process.platform === 'win32'
        ? 'C:\\Windows\\System32\\ddnetx-diag.zip'
        : '/etc/ddnetx-diag.zip'
    const result = await invoke(IPC.diagnosticsExport, forbidden)
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('DIAGNOSTICS_PATH_FORBIDDEN')
  })

  it('拒绝用 .. 逃逸出 userData 的路径', async () => {
    const escaped = path.join(os.tmpdir(), 'ddnetx-ipc-guard-userdata', '..', '..', 'escape.zip')
    const result = await invoke(IPC.diagnosticsExport, escaped)
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('DIAGNOSTICS_PATH_FORBIDDEN')
  })

  it('允许落在系统临时目录内的路径', async () => {
    const allowed = path.join(os.tmpdir(), 'ddnetx-ipc-guard-ok', 'diag.zip')
    const result = await invoke(IPC.diagnosticsExport, allowed)
    // 导出本身可能因为文件系统状态失败，但不能是「路径被拒绝」。
    expect(result.error?.code).not.toBe('DIAGNOSTICS_PATH_FORBIDDEN')
  })
})
