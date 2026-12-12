/**
 * 应用版本号的**唯一可靠来源**。
 *
 * ── 为什么不能直接用 app.getVersion() ────────────────────────────────
 *
 * Electron 的 `app.getVersion()` 返回「当前 app 的 package.json 的 version」，
 * 但**开发态（未打包）它读的是 electron 自己的 package.json**，拿到的是 Electron
 * 版本号而不是应用版本号。实测（2026-12-12）：
 *
 *   isPackaged: false
 *   app.getVersion()  → '40.10.6'   ← Electron 版本
 *   package.json      → '1.2.1'     ← 真实应用版本
 *
 * 后果：`compareVersions('1.2.1', '40.10.6') < 0`，于是「当前版本比线上还新」，
 * **永远不提示升级**；开发/测试环境根本无法验证更新链路。
 *
 * ── 为什么不能只信 app.getAppPath() ─────────────────────────────────
 *
 * 曾假设「开发态 appPath = 仓库根」，**实测是错的**。当启动参数是文件路径时
 * （`electron out/main/main.cjs`），Electron 把 appPath 设成该文件所在目录：
 *
 *   argv:    [electron.exe, 'out/main/main.cjs']
 *   appPath: D:\project\ddnet\DDNetX\out\main   ← 这里没有 package.json
 *
 * 于是只查 appPath 会一路失败到兜底值 0.0.0，比 40.10.6 更糟：
 * `compareVersions('0.0.0','1.2.1') > 0` 恒成立 → **每次启动都提示有更新**。
 *
 * ── 最终方案：向上查找 + 校验 name ──────────────────────────────────
 *
 * 从若干候选起点（appPath、cwd）各自逐级向上找 package.json，
 * 并用 `name === 'ddnetx'` 确认找到的是**本项目的**清单 —— 否则向上搜索
 * 很容易命中 node_modules 里某个包的 package.json，读出完全无关的版本号。
 *
 * 两态的实测行为：
 *   打包态：appPath = ...\resources\app.asar，其根就有本项目 package.json，
 *           第一层即命中，行为与之前完全一致（关键路径不受影响）；
 *   开发态：appPath = out/main 找不到 → 向上到仓库根命中；
 *           即便 appPath 链失败，cwd 通常就是仓库根，第二起点兜住。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** 读不到版本时的兜底值（明显的异常值，便于在日志里发现）。 */
export const FALLBACK_APP_VERSION = '0.0.0'

/** 本项目的 package.json name；用于确认搜到的是自己的清单而不是依赖的。 */
export const APP_PACKAGE_NAME = 'ddnetx'

/** 向上查找的最大层数。仓库根到 out/main 只有 2 层，6 层留足余量且不会爬到盘符根。 */
const MAX_ASCEND_DEPTH = 6

/**
 * 读一个 package.json 的 version；文件不存在、损坏、name 不匹配都返回 null。
 *
 * name 校验是这里的关键：向上搜索若不校验，极易命中 node_modules 里的包。
 */
function readVersionFromManifest(manifestPath: string): string | null {
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!manifest || typeof manifest !== 'object') {
      return null
    }
    const { name, version } = manifest as { name?: unknown; version?: unknown }
    if (name !== APP_PACKAGE_NAME) {
      return null
    }
    if (typeof version !== 'string' || version.trim().length === 0) {
      return null
    }
    return version.trim()
  } catch {
    return null
  }
}

/**
 * 从 startPath 开始逐级向上查找本项目 package.json，返回其 version。
 *
 * 每层都校验 name === 'ddnetx'，因此不会误取 node_modules 里依赖的版本。
 */
function searchUpwards(startPath: string): string | null {
  let current = path.resolve(startPath)
  for (let depth = 0; depth <= MAX_ASCEND_DEPTH; depth += 1) {
    const found = readVersionFromManifest(path.join(current, 'package.json'))
    if (found !== null) {
      return found
    }
    const parent = path.dirname(current)
    // 到盘符根 / 文件系统根就停，避免死循环。
    if (parent === current) {
      break
    }
    current = parent
  }
  return null
}

/**
 * 解析应用版本号。
 *
 * @param appPath 通常是 `app.getAppPath()`：开发态可能是 `out/main`，
 *                打包态是 `...\resources\app.asar`。
 * @param cwd     第二候选起点，通常是 `process.cwd()`（从仓库根启动时即仓库根）。
 * @returns 版本字符串；两个起点都找不到时返回 FALLBACK_APP_VERSION，绝不抛错。
 *
 * 绝不抛错是硬要求：这个函数也在崩溃日志路径上被调用，
 * 崩溃处理器自己再崩一次就会把唯一线索也丢掉（见 main.ts 的 writeCrashLog）。
 */
export function readAppVersion(appPath: string, cwd?: string): string {
  // 起点 1：appPath 向上（覆盖打包态 app.asar 与开发态 out/main）。
  const fromAppPath = searchUpwards(appPath)
  if (fromAppPath !== null) {
    return fromAppPath
  }

  // 起点 2：cwd 向上（覆盖「从仓库根启动」以及 appPath 完全不可用的场景）。
  const resolvedCwd = cwd ?? safeCwd()
  if (resolvedCwd) {
    const fromCwd = searchUpwards(resolvedCwd)
    if (fromCwd !== null) {
      return fromCwd
    }
  }

  return FALLBACK_APP_VERSION
}

/** 读 process.cwd()；理论上不会抛，但这里仍兜一层，保持 readAppVersion 的「绝不抛」契约。 */
function safeCwd(): string | null {
  try {
    return process.cwd()
  } catch {
    return null
  }
}