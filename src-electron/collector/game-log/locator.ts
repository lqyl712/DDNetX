/**
 * M0-8 日志定位。
 *
 * DDNet 客户端默认**不写日志**（`logfile` 默认空），必须显式开启。
 * 因此定位是多级兜底，任何一级找不到都继续往下，最后才报 not-found。
 *
 * 优先级：
 *   1. settings_ddnet.cfg 里 `logfile "..."` 非空值（相对路径按 appDataDir 解析）
 *   2. appDataDir/ddnet-logs/ 下最新的 .log
 *   3. appDataDir/*.log（排除 autoexec_server.log）
 *   4. installDirs 里各安装目录（含其 ddnet-logs/ 子目录）
 *
 * 只读：不创建目录、不创建文件、不改 cfg。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface LocateOptions {
  /** %APPDATA%/DDNet，同时也是相对路径的解析基准。 */
  appDataDir: string
  /** settings_ddnet.cfg 的路径；缺省时回退到 appDataDir/settings_ddnet.cfg。 */
  cfgPath?: string
  /** 可选安装目录（Steam / 自定义路径），按顺序探测。 */
  installDirs?: string[]
}

export type LocateSource = 'cfg' | 'logs-dir' | 'appdata-glob' | 'install-dir'

export type LocateResult =
  | { found: true; path: string; source: LocateSource }
  | { found: false; reason: 'no-cfg-logfile' | 'not-found' }

/** 服务端日志合并文件，不含客户端事件，必须排除。 */
export const EXCLUDED_LOG_BASENAME = 'autoexec_server.log'

/** 从 cfg 文本里抽出 logfile 的值；没有该变量或值为空串时返回 null。 */
export function parseCfgLogfile(cfgText: string): string | null {
  for (const rawLine of String(cfgText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    // 允许前导 `k` 之类的命令标识（autoexec 风格），只认 logfile 这个变量名。
    const match = /^(?:\S+\s+)?logfile\s+(?:"([^"]*)"|(\S*))\s*$/.exec(line)
    if (!match) {
      continue
    }
    const value = (match[1] ?? match[2] ?? '').trim()
    if (value) {
      return value
    }
    return null
  }
  return null
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function readTextIfPossible(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function isExcluded(filePath: string): boolean {
  return path.basename(filePath).toLowerCase() === EXCLUDED_LOG_BASENAME
}

/** 目录下所有 .log 文件按 mtime 降序；目录不存在或不可读时返回空数组。 */
function listLogsByMtime(dir: string): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }

  const rows: Array<{ file: string; mtimeMs: number }> = []
  for (const entry of entries) {
    // 只认常规文件；软链接等忽略（Windows 上少见，出现也不值得跟）。
    if (!entry.isFile()) {
      continue
    }
    if (path.extname(entry.name).toLowerCase() !== '.log') {
      continue
    }
    const file = path.join(dir, entry.name)
    if (isExcluded(file)) {
      continue
    }
    let mtimeMs = 0
    try {
      mtimeMs = fs.statSync(file).mtimeMs
    } catch {
      continue
    }
    rows.push({ file, mtimeMs })
  }

  rows.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file))
  return rows.map((row) => row.file)
}

/** 取一组目录里最新的 .log。 */
function latestLogIn(directories: string[]): string | null {
  let best: string | null = null
  let bestMtime = -Infinity
  for (const dir of directories) {
    if (!dir) {
      continue
    }
    const files = listLogsByMtime(dir)
    if (files.length === 0) {
      continue
    }
    const candidate = files[0]
    let mtimeMs = 0
    try {
      mtimeMs = fs.statSync(candidate).mtimeMs
    } catch {
      continue
    }
    if (mtimeMs > bestMtime) {
      best = candidate
      bestMtime = mtimeMs
    }
  }
  return best
}

/**
 * 按 4 级优先级定位客户端日志文件。
 *
 * 决策说明：
 * - cfg 明确写了 logfile 但该文件不存在时，**继续往下兜底**（客户端可能还没写出第一行），
 *   最终 reason 记为 'not-found' 而不是 'no-cfg-logfile'；
 *   只有 cfg 存在却没有 logfile 值（或 cfg 不存在）且全部兜底失败，才是 'no-cfg-logfile'。
 * - cfg 显式指定 autoexec_server.log 时**尊重用户配置**，不做排除；
 *   自动发现（2/3/4 级）一律排除，避免读到服务端日志。
 */
export function locateLogFile(opts: LocateOptions): LocateResult {
  const appDataDir = String(opts.appDataDir ?? '').trim()
  const cfgPath = opts.cfgPath && opts.cfgPath.trim()
    ? opts.cfgPath.trim()
    : path.join(appDataDir, 'settings_ddnet.cfg')

  // 1. cfg 的 logfile
  const cfgText = readTextIfPossible(cfgPath)
  const cfgLogfile = cfgText === null ? null : parseCfgLogfile(cfgText)
  if (cfgLogfile) {
    const resolved = path.isAbsolute(cfgLogfile)
      ? cfgLogfile
      : path.join(appDataDir, cfgLogfile)
    if (isFile(resolved)) {
      return { found: true, path: resolved, source: 'cfg' }
    }
  }

  // 2. appDataDir/ddnet-logs/ 最新 .log
  const logsDir = path.join(appDataDir, 'ddnet-logs')
  const fromLogsDir = latestLogIn([logsDir])
  if (fromLogsDir) {
    return { found: true, path: fromLogsDir, source: 'logs-dir' }
  }

  // 3. appDataDir/*.log（已排除 autoexec_server.log）
  const fromAppData = latestLogIn([appDataDir])
  if (fromAppData) {
    return { found: true, path: fromAppData, source: 'appdata-glob' }
  }

  // 4. 安装目录（含其 ddnet-logs 子目录）
  const installDirs = (opts.installDirs ?? [])
    .map((dir) => String(dir ?? '').trim())
    .filter((dir) => dir.length > 0)
  if (installDirs.length > 0) {
    const fromInstall = latestLogIn(
      installDirs.flatMap((dir) => [dir, path.join(dir, 'ddnet-logs')])
    )
    if (fromInstall) {
      return { found: true, path: fromInstall, source: 'install-dir' }
    }
  }

  return {
    found: false,
    reason: cfgLogfile ? 'not-found' : 'no-cfg-logfile'
  }
}
