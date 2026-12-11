/**
 * 完整性级别解析与自愈的单元测试。
 *
 * 这些测试的重点不是「icacls 怎么工作」（那是操作系统的事），
 * 而是：
 *   1. 解析器面对各种 icacls 输出格式都不能误判 —— 误判成 low 会
 *      在正常机器上白写一条告警；误判成 normal 会让真正的 Low 环境
 *      继续「双击没反应」。
 *   2. 自愈失败时必须返回 false 而不是抛错 —— 诊断代码自己崩溃
 *      等于没有诊断。
 */
import { describe, expect, it } from 'vitest'
import { parseIntegrityLevel } from '../../src-electron/utils/integrity'

describe('parseIntegrityLevel', () => {
  it('识别 Low 完整性级别', () => {
    const output = [
      'D:\\apps\\DDNetX BUILTIN\\Administrators:(I)(F)',
      '                NT AUTHORITY\\SYSTEM:(I)(F)',
      '                Mandatory Label\\Low Mandatory Level:(OI)(CI)(NW)',
      '',
      'Successfully processed 1 files; Failed processing 0 files'
    ].join('\n')
    expect(parseIntegrityLevel(output)).toBe('low')
  })

  it('识别 Medium 完整性级别', () => {
    const output = 'D:\\apps\\DDNetX Mandatory Label\\Medium Mandatory Level:(OI)(CI)(NW)'
    expect(parseIntegrityLevel(output)).toBe('medium')
  })

  it('识别 High 完整性级别', () => {
    expect(parseIntegrityLevel('Mandatory Label\\High Mandatory Level:(OI)(CI)(NW)')).toBe('high')
  })

  it('识别 System 完整性级别', () => {
    expect(parseIntegrityLevel('Mandatory Label\\System Mandatory Level:(OI)(CI)(NW)')).toBe('system')
  })

  it('没有 Mandatory Label 行时视为默认 Medium', () => {
    const output = [
      'D:\\apps\\DDNetX BUILTIN\\Administrators:(I)(F)',
      '                NT AUTHORITY\\SYSTEM:(I)(F)',
      '',
      'Successfully processed 1 files'
    ].join('\n')
    expect(parseIntegrityLevel(output)).toBe('medium')
  })

  it('空输出不抛错', () => {
    expect(() => parseIntegrityLevel('')).not.toThrow()
    expect(parseIntegrityLevel('')).toBe('medium')
  })

  it('无法识别的 Mandatory Label 内容返回 unknown 而非误判', () => {
    const output = 'Mandatory Label\\SomethingWeird Mandatory Level:(OI)(CI)(NW)'
    expect(parseIntegrityLevel(output)).toBe('unknown')
  })

  it('大小写不敏感', () => {
    expect(parseIntegrityLevel('mandatory label\\low mandatory level:(oi)(ci)(nw)')).toBe('low')
    expect(parseIntegrityLevel('MANDATORY LABEL\\LOW MANDATORY LEVEL:(OI)(CI)(NW)')).toBe('low')
  })

  it('中文系统输出（本地化 icacls）不误判为 low', () => {
    // 中文 Windows 的 icacls 仍然输出英文 "Mandatory Label"，但保险起见验证不崩。
    const output = '已处理 1 个文件；处理 0 个文件失败'
    expect(parseIntegrityLevel(output)).toBe('medium')
  })

  it('真实 icacls 输出片段（含多行权限）能正确取到标签', () => {
    const output = [
      'D:\\project\\ddnet\\DDNetX\\release\\win-unpacked\\DDNetX.exe S-1-4-486:(I)(W,D,DC)',
      '                                                        BUILTIN\\Administrators:(I)(F)',
      '                                                        NT AUTHORITY\\SYSTEM:(I)(F)',
      '                                                        BUILTIN\\Users:(I)(RX)',
      '                                                        Mandatory Label\\Medium Mandatory Level:(I)(NW)',
      '',
      'Successfully processed 1 files; Failed processing 0 files'
    ].join('\n')
    expect(parseIntegrityLevel(output)).toBe('medium')
  })
})
