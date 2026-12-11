import path from 'node:path'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { Logger } from '../utils/logger'
import { AppException } from '../utils/result'
import type { UpdateInstallKind } from '@shared/contracts'

export interface UpdateInstallerOptions {
  installKind: UpdateInstallKind
  installerPath: string
  /** 当前 ddnetx.exe 的绝对路径；便携版自替换时使用。 */
  executablePath: string
  /** 更新包落盘目录，用于生成替换脚本。 */
  updatesDir: string
  /** 覆盖 Electron 退出逻辑，便于测试。 */
  quit?: () => void
  /** 覆盖进程启动逻辑，便于测试。 */
  spawnImpl?: typeof spawn
}

/**
 * 执行安装：
 * - nsis：直接以 `/S` 静默参数运行安装包（安装器自身会先结束旧进程），随后退出当前程序。
 * - portable：生成一个延迟批处理，等待当前进程退出后覆盖 exe 并重启。
 */
export async function launchInstaller(options: UpdateInstallerOptions): Promise<void> {
  const logger = new Logger('UpdateInstaller')
  const { installKind, installerPath } = options

  if (installKind === 'unsupported') {
    throw new AppException('UPDATE_UNSUPPORTED', '当前平台不支持自动安装更新')
  }

  const spawnImpl = options.spawnImpl ?? spawn

  if (installKind === 'nsis') {
    logger.info(`启动 NSIS 静默安装：${installerPath}`)
    const child = spawnImpl(installerPath, ['/S', '--updated'], {
      detached: true,
      stdio: 'ignore'
    })
    child.unref?.()
    options.quit?.()
    return
  }

  // portable：写一个自删除批处理，等待本进程释放文件锁后再覆盖并重启。
  const scriptPath = path.join(options.updatesDir, 'apply-update.cmd')
  const targetName = path.basename(options.executablePath)
  const script = [
    '@echo off',
    'setlocal',
    'ping 127.0.0.1 -n 3 > nul',
    ':waitloop',
    `tasklist /fi "PID eq %DDNETX_PID%" | find "%DDNETX_PID%" > nul`,
    'if not errorlevel 1 (',
    '  ping 127.0.0.1 -n 2 > nul',
    '  goto waitloop',
    ')',
    `move /y "${installerPath}" "${options.executablePath}" > nul`,
    'if errorlevel 1 (',
    `  echo 覆盖更新失败："${options.executablePath}" > "${path.join(options.updatesDir, 'update-error.log')}"`,
    '  exit /b 1',
    ')',
    `start "" "${options.executablePath}"`,
    'del "%~f0"',
    ''
  ].join('\r\n')

  await fs.writeFile(scriptPath, script, 'utf8')
  logger.info(`启动便携版自替换脚本：${scriptPath}`)

  const child = spawnImpl('cmd.exe', ['/c', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      DDNETX_PID: String(process.pid),
      DDNETX_TARGET: targetName
    }
  })
  child.unref?.()
  options.quit?.()
}
