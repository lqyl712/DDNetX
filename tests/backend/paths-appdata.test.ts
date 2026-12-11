import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppPaths } from '../../src-electron/services/Paths'

describe('DDNet 配置候选路径（win32）', () => {
  it('优先使用 %APPDATA%，而不是拼接 homePath', () => {
    const original = process.env.APPDATA
    try {
      process.env.APPDATA = path.join('D:\\profiles', 'alice', 'Roaming')
      const paths = new AppPaths({
        rootDir: 'D:/app',
        userDataPath: 'D:/data',
        homePath: path.join('C:\\Users', 'alice'),
        platform: 'win32'
      })
      const candidates = paths.getCandidatesForDDNetConfig()
      expect(candidates[0]).toBe(path.join('D:\\profiles', 'alice', 'Roaming', 'DDNet', 'settings_ddnet.cfg'))
      // homePath 拼接只作为回退，不再占据第一位。
      expect(candidates).toHaveLength(2)
      expect(candidates[1]).toBe(path.join('C:\\Users', 'alice', '.ddnet', 'settings_ddnet.cfg'))
    } finally {
      if (original === undefined) {
        delete process.env.APPDATA
      } else {
        process.env.APPDATA = original
      }
    }
  })

  it('%APPDATA% 缺失时回退到 homePath/AppData/Roaming', () => {
    const original = process.env.APPDATA
    try {
      delete process.env.APPDATA
      const home = path.join('C:\\Users', 'alice')
      const paths = new AppPaths({
        rootDir: 'D:/app',
        userDataPath: 'D:/data',
        homePath: home,
        platform: 'win32'
      })
      expect(paths.getCandidatesForDDNetConfig()[0]).toBe(
        path.join(home, 'AppData', 'Roaming', 'DDNet', 'settings_ddnet.cfg')
      )
    } finally {
      if (original !== undefined) {
        process.env.APPDATA = original
      }
    }
  })

  it('显式配置路径优先于一切候选', () => {
    const paths = new AppPaths({
      rootDir: 'D:/app',
      userDataPath: 'D:/data',
      homePath: 'C:/Users/alice',
      platform: 'win32',
      configPath: 'E:/custom/settings_ddnet.cfg'
    })
    expect(paths.getCandidatesForDDNetConfig()).toEqual(['E:/custom/settings_ddnet.cfg'])
  })
})
