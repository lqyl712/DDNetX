import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dedupePaths } from '../../src-electron/utils/uniquePaths'

describe('崩溃日志候选路径去重（W5）', () => {
  it('完全相同的路径只保留一个', () => {
    const file = path.join('/data', 'user', 'boot.log')
    expect(dedupePaths([file, file, file], 'linux')).toEqual([file])
  })

  it('消掉 . 与 .. 后相同视为重复，保留首次出现的写法', () => {
    const base = path.join('/data', 'user')
    const first = path.join(base, 'boot.log')
    const second = path.join(base, '.', 'boot.log')
    const third = path.join(base, 'nested', '..', 'boot.log')
    expect(dedupePaths([first, second, third], 'linux')).toEqual([first])
  })

  it('Windows 下大小写不同视为同一个路径', () => {
    const first = 'C:\\Users\\Me\\AppData\\Roaming\\DDNetX\\boot.log'
    const second = 'c:\\users\\me\\appdata\\roaming\\ddnetx\\boot.log'
    expect(dedupePaths([first, second], 'win32')).toEqual([first])
  })

  it('真正不同的目录全部保留，顺序不变', () => {
    const a = path.join('/data', 'user', 'boot.log')
    const b = path.join('/tmp', 'boot.log')
    const c = path.join('/app', 'boot.log')
    expect(dedupePaths([a, b, c], 'linux')).toEqual([a, b, c])
  })

  it('空数组返回空数组', () => {
    expect(dedupePaths([], 'linux')).toEqual([])
  })
})
