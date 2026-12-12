import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { registerIpcHandlers } from './ipc'
import { AppContext } from './services/AppContext'
import { parseDeepLink } from './services/WindowManager'
import { readAppVersion } from './utils/appVersion'
import { ensureAppDirectoryIntegrity } from './utils/integrity'
import { Logger } from './utils/logger'
import { dedupePaths } from './utils/uniquePaths'
import { isE2eEnvironment } from './utils/windowLifecycle'

const logger = new Logger('Main')
const DDNETX_PROTOCOL = 'ddnetx'

// ── GPU / 图形兼容性开关（必须在 app ready 之前）────────────────────────
//
// 为什么需要：部分 Windows 环境（虚拟机、远程桌面、老旧显卡驱动、
// 无硬件加速的服务器会话）下，Electron 的 GPU 进程初始化会直接失败，
// 表现为进程收到 STATUS_BREAKPOINT (0x80000003) 后静默退出——
// 没有窗口、没有日志、JS 一行都不执行，用户只看到「双击没反应」。
//
// 这些开关是 Electron 官方推荐的兼容性回退，不影响正常机器上的渲染质量：
// 有硬件加速时仍走 GPU，只有失败时才降级。
//
// 用户也可以用环境变量覆盖：DDNETX_DISABLE_GPU=1 强制软件渲染。
const forceSoftwareRendering = process.env.DDNETX_DISABLE_GPU === '1'
if (forceSoftwareRendering) {
  app.disableHardwareAcceleration()
}
// 渲染沙箱默认开启。JS 层 appendSwitch 在 sandbox 初始化时已经太晚，
// 救不了任何启动崩溃（实测：无 CLI flag 时 JS 代码一行都不会执行）。
// 因此这里只保留一个显式的、可审计的逃生口。
if (process.env.DDNETX_DISABLE_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox')
  app.commandLine.appendSwitch('disable-gpu-sandbox')
}
// 避免 GPU 进程反复崩溃拖死主进程：失败时自动回退软件渲染。
app.commandLine.appendSwitch('disable-gpu-driver-bug-workarounds')
app.commandLine.appendSwitch('use-angle', 'd3d11')


/**
 * 安全读取 Electron 信息：app 未就绪或模块不可用时返回占位符，绝不抛错。
 *
 * 这是崩溃日志的第一要求——诊断函数自己崩溃，等于没有诊断。
 */
function safeInfo(read: () => string, fallback = '?'): string {
  try {
    return read()
  } catch {
    return fallback
  }
}

/**
 * 候选写入位置：userData、临时目录、exe 同级、cwd。任一处成功即可。
 *
 * **必须去重**：开发态与部分安装形态下，userData 与 cwd/exe 目录常是同一个
 * 目录，于是同一份 boot.log 会写下两行完全相同的内容——排查时看起来像
 * 「应用启动了两次」，反而制造误导。
 *
 * Windows 路径大小写不敏感，去重键用 resolve + toLowerCase 归一化；
 * 保留首次出现的原始写法（写文件时用原样路径）。
 */
function crashLogTargets(fileName: string): string[] {
  const candidates: string[] = []
  try {
    candidates.push(path.join(app.getPath('userData'), fileName))
  } catch {
    // app 不可用：跳过
  }
  try {
    candidates.push(path.join(app.getPath('temp'), fileName))
  } catch {
    // 同上
  }
  try {
    candidates.push(path.join(path.dirname(app.getPath('exe')), fileName))
  } catch {
    // 同上
  }
  // 最后兜底：当前工作目录与进程可执行文件同级
  try {
    candidates.push(path.join(process.cwd(), fileName))
  } catch {
    // 同上
  }
  if (process.execPath) {
    try {
      candidates.push(path.join(path.dirname(process.execPath), fileName))
    } catch {
      // 同上
    }
  }

  return dedupePaths(candidates)
}

/**
 * 崩溃落盘：把错误写进文件，而不是只写 console。
 *
 * 为什么必须有：打包后的 Windows 应用没有控制台窗口，console 输出全部丢失。
 * 启动期的任何异常都会变成「双击无反应」——没有窗口、没有日志、没有提示。
 *
 * 健壮性要求（关键）：本函数自身绝不能抛错。
 * 曾因为内部调用 app.getVersion() 而崩在 uncaughtException 处理器里，
 * 导致「连崩溃日志都没有」，把唯一线索也弄丢了。所有 app 调用都必须走 safeInfo。
 */
function writeCrashLog(stage: string, error: unknown): void {
  let detail = ''
  try {
    detail =
      error instanceof Error
        ? `${error.name}: ${error.message}\n${error.stack ?? ''}`
        : String(error)
  } catch {
    detail = '(错误对象无法序列化)'
  }

  const text = [
    '=== DDNetX 启动失败 ===',
    `时间: ${new Date().toISOString()}`,
    `阶段: ${stage}`,
    // 不用 app.getVersion()：开发态它返回的是 Electron 版本（实测 40.10.6），
    // 崩溃日志里写一个错误的应用版本会直接误导排障。见 utils/appVersion.ts。
    `版本: ${safeInfo(() => readAppVersion(app.getAppPath(), process.cwd()))}`,
    `Electron: ${process.versions.electron ?? '?'}`,
    `Node: ${process.versions.node ?? '?'}`,
    `平台: ${process.platform} ${process.arch}`,
    `打包: ${safeInfo(() => String(app.isPackaged))}`,
    `appPath: ${safeInfo(() => app.getAppPath())}`,
    `userData: ${safeInfo(() => app.getPath('userData'))}`,
    `execPath: ${process.execPath ?? '?'}`,
    `cwd: ${safeInfo(() => process.cwd())}`,
    `ELECTRON_RUN_AS_NODE: ${process.env.ELECTRON_RUN_AS_NODE ?? '(未设置)'}`,
    '',
    '--- 错误详情 ---',
    detail,
    ''
  ].join('\n')

  for (const target of crashLogTargets('startup-error.log')) {
    try {
      mkdirSync(path.dirname(target), { recursive: true })
      appendFileSync(target, text + '\n', 'utf8')
    } catch {
      // 单个目标失败不影响其它目标
    }
  }

  try {
    console.error(text)
  } catch {
    // 无控制台时忽略
  }
}

/**
 * 启动标记：在模块加载最早期写一行，证明 JS 已经开始执行。
 *
 * 用途：如果用户报告「双击无反应」而这里没有文件，
 * 就能确定失败发生在模块加载阶段（ESM/CJS 解析、依赖缺失），
 * 而不是我们的业务代码——两者的排查方向完全不同。
 */
function writeBootMarker(): void {
  const text =
    `[boot] ${new Date().toISOString()} electron=${process.versions.electron ?? '?'} ` +
    `node=${process.versions.node ?? '?'} packaged=${safeInfo(() => String(app.isPackaged))}\n`
  for (const target of crashLogTargets('boot.log')) {
    try {
      mkdirSync(path.dirname(target), { recursive: true })
      appendFileSync(target, text, 'utf8')
    } catch {
      // 同上
    }
  }
}

// 完整性级别自检与自愈（必须在任何 Chromium 子进程创建之前）。
//
// 安装目录若被降为 Low 完整性级别，Chromium 的 zygote/GPU 子进程会在
// 建立共享内存时被拒绝，整个应用以 STATUS_BREAKPOINT (0x80000003) 静默退出。
// 用户只看到「双击没反应」，无法理解也无法自行修复。
//
// 这里在启动最早期检查并尝试恢复；失败也不阻断启动（宁可让它崩，
// 也不要因为诊断代码自己出错而让正常环境无法使用）。
try {
  const integrity = ensureAppDirectoryIntegrity(process.execPath)
  if (integrity.isLow) {
    // 这是「双击没反应」最隐蔽的成因之一：JS 能跑、boot.log 能写，
    // 但 Chromium 子进程起不来，进程静默消失。必须留下明确结论。
    logger.error('安装目录完整性级别为 Low，Chromium 子进程将无法启动', {
      level: integrity.level,
      message: integrity.message
    })
    if (integrity.message) {
      writeCrashLog('integrity-low', new Error(integrity.message))
    }
  } else if (integrity.checked) {
    logger.debug('安装目录完整性级别正常', { level: integrity.level })
  }
} catch (error) {
  // 诊断失败绝不能影响启动。
  logger.warn('完整性级别自检失败（已忽略）', { error: String(error) })
}

writeBootMarker()
process.on('uncaughtException', (error) => {
  writeCrashLog('uncaughtException', error)
  app.exit(1)
})
process.on('unhandledRejection', (reason) => {
  writeCrashLog('unhandledRejection', reason)
})

if (process.env.DDNETX_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.DDNETX_USER_DATA))
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  // 已有实例在运行：正常退出，但**必须留一行日志**。
  // 之前这里直接 app.quit()，退出码 0 且零日志，用户看到「双击没反应」，
  // 支持人员完全无法区分「被单例挡掉」和「启动崩溃」。
  logger.info('已有实例在运行，本次启动直接退出（单实例锁）')
  app.quit()
} else {
  let context: AppContext | null = null
  let pendingDeepLink = findDeepLink(process.argv)

  app.setAsDefaultProtocolClient(DDNETX_PROTOCOL)

  app.on('second-instance', (_event, argv) => {
    const deepLink = findDeepLink(argv)
    if (deepLink) {
      context?.windowManager.handleDeepLink(deepLink)
    } else {
      context?.windowManager.show()
    }
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (!context) {
      pendingDeepLink = url
    } else {
      context.windowManager.handleDeepLink(url)
    }
  })

  app.whenReady()
    .then(async () => {
      app.setAppUserModelId('com.ddnetx.app')
      const rootDir = app.getAppPath()
      const userDataPath = process.env.DDNETX_USER_DATA
        ? path.resolve(process.env.DDNETX_USER_DATA)
        : app.getPath('userData')

      // 版本号从 package.json 读，**不能用 app.getVersion()**：
      // 开发态它返回 Electron 自己的版本（实测 40.10.6 而非 1.2.1），
      // 会让 compareVersions 认为当前版本比线上还新，更新检查永远不提示。
      //
      // 注意 rootDir（= app.getAppPath()）**不一定**是仓库根：用
      // `electron out/main/main.cjs` 启动时它是 out/main。所以 readAppVersion
      // 会从 rootDir 与 cwd 两个起点各自向上找带 name='ddnetx' 的 package.json。
      const version = readAppVersion(rootDir, process.cwd())

      context = await AppContext.create({
        rootDir,
        userDataPath,
        version,
        platform: process.platform,
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath
      })

      context.windowManager.createMainWindow()
      context.windowManager.createTray()
      context.windowManager.registerShortcuts()
      context.updater.setExecutablePath(app.getPath('exe'))
      context.updater.setQuitHandler(() => {
        context?.windowManager.setQuitting(true)
        app.quit()
      })
      registerIpcHandlers(context)

      if (!process.env.DDNETX_USER_DATA) {
        context.startBackgroundServices()
        context.startUpdateCheck()
      }

      if (pendingDeepLink) {
        context.windowManager.handleDeepLink(pendingDeepLink)
        pendingDeepLink = null
      }

      app.on('activate', () => {
        context?.windowManager.show()
      })
    })
    .catch((error) => {
      writeCrashLog('app.whenReady / AppContext.create', error)
      logger.error('应用启动失败', error)
      // 不直接 quit：让用户能看到错误对话框（若有），并确保崩溃日志已落盘。
      app.exit(1)
    })

  app.on('window-all-closed', () => {
    if (isE2eEnvironment()) {
      app.quit()
    }
  })

  app.on('before-quit', () => {
    context?.windowManager.setQuitting(true)
  })

  // 退出前必须**等** dispose 完成：dispose 里会停 tail、清定时器、关数据库。
  // 原来的 `void context.dispose()` 让进程在释放过程中就退出，
  // 结果是 WAL 句柄没关（下次启动可能看到 -wal/-shm 残留）与日志尾部丢失。
  // preventDefault + 显式 exit 是 Electron 里唯一能「先异步清理再退出」的写法；
  // quitting 标志防止 exit 再次触发 will-quit 形成死循环。
  let quitting = false
  app.on('will-quit', (event) => {
    if (quitting) {
      return
    }
    quitting = true
    event.preventDefault()

    let hardTimeout: NodeJS.Timeout | null = null
    const finish = (): void => {
      if (hardTimeout) {
        clearTimeout(hardTimeout)
        hardTimeout = null
      }
      try {
        app.exit(0)
      } catch (error) {
        logger.error('退出失败', error)
      }
    }
    // 兜底：dispose 卡住（磁盘 IO / 句柄不释放）时也不能让应用永远退不掉，
    // 否则用户只能去任务管理器杀进程——那正是我们要消灭的体验。
    // 不 unref：dispose 若卡在「无事可做的 await」上，事件循环会空转，
    // unref 的定时器不会触发，应用就永远退不掉——兜底必须是真的兜底。
    hardTimeout = setTimeout(() => {
      logger.warn('释放资源超时（5s），强制退出')
      finish()
    }, 5_000)
    if (!context) {
      finish()
      return
    }
    void context
      .dispose()
      .catch((error) => {
        logger.error('释放应用资源失败', error)
      })
      .finally(finish)
  })
}

function findDeepLink(argv: string[]): string | null {
  return argv.find((value) => parseDeepLink(value) !== null) ?? null
}
