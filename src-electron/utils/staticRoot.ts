/**
 * 静态资源根目录的定位。
 *
 * ── 问题 ────────────────────────────────────────────────────────────
 *
 * `app.getAppPath()` 在开发态**不一定**是仓库根。当启动参数是文件路径时
 * （`electron out/main/main.cjs`），Electron 把 appPath 设成该文件所在目录：
 *
 *   argv:    [electron.exe, 'out/main/main.cjs']
 *   appPath: D:\project\ddnet\DDNetX\out\main   ← 没有 images/
 *
 * 而 `images/` 在仓库根。于是开发态下 `imagesPath()` 指向 `out/main/images`，
 * 那个目录不存在 → 托盘图标、窗口 logo 全部取不到（托盘会退化成空图标）。
 *
 * ── 方案 ────────────────────────────────────────────────────────────
 *
 * 从给定起点逐级向上找**包含 images 目录**的那一层。
 * 打包态根本不会走到这里（`isPackaged && resourcesPath` 优先，见 Paths.imagesPath），
 * 所以这条逻辑只影响开发态，**关键路径零风险**。
 */
import { statSync } from 'node:fs'
import path from 'node:path'

/** 向上查找的最大层数（仓库根到 out/main 只有 2 层）。 */
const MAX_ASCEND_DEPTH = 6

/** 某个路径是否是一个真实存在的目录。 */
function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}

/**
 * 从 startPath 逐级向上查找包含 images 子目录的那一层，返回该层路径。
 *
 * @returns 找到时返回该目录；找不到返回 null（调用方保留原路径，行为不变）。
 */
export function resolveImagesRoot(startPath: string): string | null {
  let current = path.resolve(startPath)
  for (let depth = 0; depth <= MAX_ASCEND_DEPTH; depth += 1) {
    if (isDirectory(path.join(current, 'images'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  return null
}

/**
 * 修正静态资源根目录：优先用 appPath 向上找，再试 cwd。
 *
 * 两处都找不到时**原样返回 rootDir**，让行为与改动前完全一致 ——
 * 这个函数只负责「在明显找错时纠正」，不负责保证一定找到。
 */
export function resolveStaticRoot(rootDir: string, cwd?: string): string {
  const fromRoot = resolveImagesRoot(rootDir)
  if (fromRoot !== null) {
    return fromRoot
  }
  if (cwd) {
    const fromCwd = resolveImagesRoot(cwd)
    if (fromCwd !== null) {
      return fromCwd
    }
  }
  return rootDir
}