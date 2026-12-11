import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isInsideDirectory } from '../../src-electron/utils/pathGuard'

describe('路径白名单边界（诊断包导出）', () => {
  const root = path.resolve('/data/ddnetx')

  it('root 本身与子路径都允许', () => {
    expect(isInsideDirectory(root, root, 'linux')).toBe(true)
    expect(isInsideDirectory(path.join(root, 'diag.zip'), root, 'linux')).toBe(true)
    expect(isInsideDirectory(path.join(root, 'deep', 'nested', 'diag.zip'), root, 'linux')).toBe(true)
  })

  it('同前缀的兄弟目录不算在内（字符串前缀判断的经典漏洞）', () => {
    expect(isInsideDirectory(path.resolve('/data/ddnetx-evil/diag.zip'), root, 'linux')).toBe(false)
    expect(isInsideDirectory(path.resolve('/data/ddnetx2'), root, 'linux')).toBe(false)
  })

  it('父目录、绝对路径与 .. 逃逸都拒绝', () => {
    expect(isInsideDirectory(path.resolve('/data'), root, 'linux')).toBe(false)
    expect(isInsideDirectory('/etc/passwd', root, 'linux')).toBe(false)
    expect(isInsideDirectory(path.join(root, '..', 'escape.zip'), root, 'linux')).toBe(false)
    expect(isInsideDirectory(path.join(root, 'a', '..', '..', 'escape.zip'), root, 'linux')).toBe(false)
  })

  it('Windows 路径大小写不敏感', () => {
    const winRoot = 'C:\\Users\\Me\\AppData\\Roaming\\DDNetX'
    expect(isInsideDirectory('c:\\users\\me\\appdata\\roaming\\ddnetx\\diag.zip', winRoot, 'win32')).toBe(
      true
    )
    expect(isInsideDirectory('C:\\Users\\Me\\AppData\\Roaming\\DDNetX2\\diag.zip', winRoot, 'win32')).toBe(
      false
    )
    expect(isInsideDirectory('D:\\evil\\diag.zip', winRoot, 'win32')).toBe(false)
  })
})
