import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { AppPaths } from '../../src-electron/services/Paths'
import { isAllowedRendererNavigation } from '../../src-electron/utils/navigation'

describe('打包资源路径与渲染器导航', () => {
  it('打包态从 resources/images 读取图标，开发态从 root/images 读取', () => {
    const packaged = new AppPaths({
      rootDir: 'C:/app',
      userDataPath: 'C:/data',
      isPackaged: true,
      resourcesPath: 'C:/app/resources'
    })
    const development = new AppPaths({
      rootDir: 'C:/project',
      userDataPath: 'C:/data'
    })

    expect(packaged.imagesPath()).toBe(path.join('C:/app/resources', 'images'))
    expect(development.imagesPath()).toBe(path.join('C:/project', 'images'))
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
