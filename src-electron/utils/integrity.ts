/**
 * Windows 完整性级别（Integrity Level）诊断。
 *
 * ## 背景：一个非常隐蔽的「双击没反应」
 *
 * Windows 上每个对象都带完整性级别（Low / Medium / High / System），
 * 进程只能写 **同级或更低** 的对象。用户正常双击启动的进程是 Medium。
 *
 * 如果安装目录被降为 **Low**，会发生一件很难排查的事：
 *
 *   - 主进程能执行 JS，甚至能写出 boot.log；
 *   - 但 Chromium 的 zygote / GPU 子进程在建立共享内存和缓存时被拒绝；
 *   - 整个应用以 `STATUS_BREAKPOINT (0x80000003)` 静默退出；
 *   - 用户看到的就是「双击没反应」，且没有任何报错。
 *
 * 这类 Low 标签不是用户主动设置的，常见来源是沙箱工具、安全软件、
 * 企业策略对工作目录的加固。
 *
 * ## 关键实测结论（决定本模块的形态）
 *
 * 1. **进程 IL 由可执行文件决定**，不是目录。目录 Low + 文件 Medium → 正常。
 * 2. **Low 进程无法提升自己的 IL**。给文件设 Medium 需要 WRITE_OWNER，
 *    而 Low 进程对 Medium 对象没有这个权限。所以「启动时自愈」在
 *    真正的 Low 环境里**不可能成功**——这个方向已被实测否决。
 * 3. **`--no-sandbox` 也救不了**。崩溃点在共享内存初始化，不在 sandbox 策略。
 *
 * 因此本模块**只做诊断，不做自愈**：把真实原因写进日志，让支持人员
 * 不必再猜；同时在启动早期就把结论落盘，避免用户「什么都拿不到」。
 *
 * ## 真正的修复在安装层
 *
 * NSIS 安装到 `%LOCALAPPDATA%\\Programs\\DDNetX`（默认 Medium），
 * 这是绝大多数用户的路径，不需要任何额外处理。
 * 只有「手动解压到被降权的目录」这一种情况需要用户移动文件，
 * 此时日志会明确告诉他怎么做。
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

/** 检测结果，便于测试与日志。 */
export interface IntegrityReport {
  /** 是否真正执行了检测（非 Windows 恒为 false）。 */
  checked: boolean
  /** 检测到的完整性级别；无法判断时为 `unknown`。 */
  level: IntegrityLevel
  /** 是否检测到 Low（即会导致 Chromium 子进程启动失败）。 */
  isLow: boolean
  /** 面向用户/支持人员的说明，null 表示一切正常。 */
  message: string | null
}

export type IntegrityLevel = 'low' | 'medium' | 'high' | 'system' | 'unknown'

/** 检测指定可执行文件的完整性级别。 */
export function inspectIntegrityLevel(executablePath: string): IntegrityReport {
  const idle: IntegrityReport = {
    checked: false,
    level: 'unknown',
    isLow: false,
    message: null
  }

  if (process.platform !== 'win32' || !existsSync(executablePath)) {
    return idle
  }

  const level = readIntegrityLevel(executablePath)
  if (level !== 'low') {
    return { ...idle, checked: true, level }
  }

  return {
    checked: true,
    level: 'low',
    isLow: true,
    message:
      '安装目录的完整性级别为 Low，Chromium 子进程无法初始化，应用会静默退出。' +
      '请把 DDNetX 安装或解压到用户目录（例如 %LOCALAPPDATA%\\Programs\\DDNetX），' +
      '不要放在被安全软件/沙箱降权的目录下。'
  }
}

/** 用 icacls 读取完整性级别；任何失败都返回 unknown，绝不抛错。 */
export function readIntegrityLevel(targetPath: string): IntegrityLevel {
  try {
    const output = execFileSync('icacls', [targetPath], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    return parseIntegrityLevel(output)
  } catch {
    return 'unknown'
  }
}

/** 从 icacls 输出里解析 Mandatory Label 行。独立成纯函数便于测试。 */
export function parseIntegrityLevel(icaclsOutput: string): IntegrityLevel {
  // 形如：Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)
  const match = icaclsOutput.match(/Mandatory Label\\?(Low|Medium|High|System) Mandatory Level/i)
  if (!match) {
    // 没有 Mandatory Label 行 = 继承默认（Medium）
    return icaclsOutput.includes('Mandatory Label') ? 'unknown' : 'medium'
  }
  const raw = match[1]?.toLowerCase()
  if (raw === 'low') {
    return 'low'
  }
  if (raw === 'medium') {
    return 'medium'
  }
  if (raw === 'high') {
    return 'high'
  }
  if (raw === 'system') {
    return 'system'
  }
  return 'unknown'
}

/**
 * 应用启动时调用：检查**可执行文件本身**。
 *
 * 用 exe 路径而不是 process.cwd()：快捷方式启动时 cwd 可能是
 * System32 或用户主目录，与安装位置无关。
 */
export function ensureAppDirectoryIntegrity(executablePath: string): IntegrityReport {
  return inspectIntegrityLevel(executablePath)
}
