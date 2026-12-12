import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { AppPaths } from '../../src-electron/services/Paths'
import { isAllowedRendererNavigation } from '../../src-electron/utils/navigation'

describe('打包资源路径与渲染器导航', () => {
  it('打包态从 resources/images 读取图标（开发态的向上查找见 static-root.test.ts）', () => {
    const packaged = new AppPaths({
      rootDir: 'C:/app',
      userDataPath: 'C:/data',
      isPackaged: true,
      resourcesPath: 'C:/app/resources'
    })

    // 打包态是关键路径，逻辑完全不变：extraResources 把 images 放在 resources/images。
    expect(packaged.imagesPath()).toBe(path.join('C:/app/resources', 'images'))
  })

  it('开发态在 rootDir 找不到 images 时向上查找（修复 out/main 启动场景）', async () => {
    const { mkdirSync, mkdtempSync, rmSync } = await import('node:fs')
    const os = await import('node:os')
    const base = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-paths-'))
    try {
      // 模拟仓库根有 images/，而 appPath 指向 out/main（没有）。
      mkdirSync(path.join(base, 'images'), { recursive: true })
      const appPath = path.join(base, 'out', 'main')
      mkdirSync(appPath, { recursive: true })

      const development = new AppPaths({ rootDir: appPath, userDataPath: path.join(base, 'data') })
      // 修复前：返回 out/main/images（不存在）→ 托盘图标取不到。
      expect(development.imagesPath()).toBe(path.join(base, 'images'))
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('仅允许本地 renderer 同源或同目录导航', () => {
    expect(
      isAllowedRendererNavigation(
        'http://localhost:5173/settings',
        'http://localhost:5173/'
      )
    ).toBe(true)
    expect(
      isAllowedRendererNavigation(
        'https://evil.example/',
        'http://localhost:5173/'
      )
    ).toBe(false)

    const rendererFile = path.join('C:/app/resources', 'renderer', 'index.html')
    const rendererUrl = pathToFileURL(rendererFile).toString()
    expect(
      isAllowedRendererNavigation(
        pathToFileURL(path.join('C:/app/resources', 'renderer', 'assets', 'app.js')).toString(),
        rendererUrl
      )
    ).toBe(true)
    expect(
      isAllowedRendererNavigation(
        pathToFileURL(path.join('C:/app', 'secret.txt')).toString(),
        rendererUrl
      )
    ).toBe(false)
  })
})
