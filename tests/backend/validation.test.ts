import { describe, expect, it } from 'vitest'
import type { ServerSort } from '@shared/contracts'
import {
  parseMapQuery,
  parseServerPingAddresses,
  parseServerQuery,
  parseSettingsPatch
} from '../../src-electron/utils/validation'

describe('settingsPatchSchema 新增字段', () => {
  it('接受合法范围内的 presenceRefreshSeconds', () => {
    expect(parseSettingsPatch({ presenceRefreshSeconds: 5 }).presenceRefreshSeconds).toBe(5)
    expect(parseSettingsPatch({ presenceRefreshSeconds: 300 }).presenceRefreshSeconds).toBe(300)
  })

  it('拒绝越界或非整数的 presenceRefreshSeconds', () => {
    expect(() => parseSettingsPatch({ presenceRefreshSeconds: 4 })).toThrow()
    expect(() => parseSettingsPatch({ presenceRefreshSeconds: 301 })).toThrow()
    expect(() => parseSettingsPatch({ presenceRefreshSeconds: 5.5 })).toThrow()
  })

  it('接受合法 renameBlacklist（clan 可为空）', () => {
    const parsed = parseSettingsPatch({
      renameBlacklist: [
        { name: 'Axiom', clan: '' },
        { name: 'Bob', clan: 'AAA' }
      ]
    })
    expect(parsed.renameBlacklist).toEqual([
      { name: 'Axiom', clan: '' },
      { name: 'Bob', clan: 'AAA' }
    ])
  })

  it('拒绝空 name 或超长 name/clan', () => {
    expect(() => parseSettingsPatch({ renameBlacklist: [{ name: '', clan: '' }] })).toThrow()
    expect(() =>
      parseSettingsPatch({ renameBlacklist: [{ name: 'x'.repeat(129), clan: '' }] })
    ).toThrow()
    expect(() =>
      parseSettingsPatch({ renameBlacklist: [{ name: 'Alice', clan: 'c'.repeat(65) }] })
    ).toThrow()
  })

  it('renameBlacklist 超过 200 项时拒绝', () => {
    const list = Array.from({ length: 201 }, (_value, index) => ({
      name: `player-${index}`,
      clan: ''
    }))
    expect(() => parseSettingsPatch({ renameBlacklist: list })).toThrow()
  })

  it('拒绝未知字段（strict）', () => {
    expect(() => parseSettingsPatch({ unknownField: true })).toThrow()
  })
})

describe('契约枚举与校验对齐（W3）', () => {
  it('serverQuery.sort 接受契约里的全部 ServerSort 取值', () => {
    // 逐个断言：漏掉任何一个（历史上漏过 'ping'）都会让前端切排序直接报错。
    const all: ServerSort[] = ['players', 'ping', 'name', 'location']
    for (const sort of all) {
      expect(parseServerQuery({ sort }).sort).toBe(sort)
    }
    expect(() => parseServerQuery({ sort: 'ghost' })).toThrow()
  })

  it('mapQuery.difficulty 限定在 1-10', () => {
    expect(parseMapQuery({ difficulty: 1 }).difficulty).toBe(1)
    expect(parseMapQuery({ difficulty: 10 }).difficulty).toBe(10)
    expect(() => parseMapQuery({ difficulty: 0 })).toThrow()
    expect(() => parseMapQuery({ difficulty: 11 })).toThrow()
    expect(() => parseMapQuery({ difficulty: 3.5 })).toThrow()
  })
})

describe('ping 地址格式校验（W3）', () => {
  it('接受 host:port（IPv4 / 域名 / 下划线 / 带协议前缀的 host 部分）', () => {
    expect(parseServerPingAddresses(['1.2.3.4:8303'])).toEqual(['1.2.3.4:8303'])
    expect(parseServerPingAddresses(['ddnet.tw:8303'])).toEqual(['ddnet.tw:8303'])
    expect(parseServerPingAddresses(['my_server-1.example.com:8303'])).toEqual([
      'my_server-1.example.com:8303'
    ])
    expect(parseServerPingAddresses(['[::1]:8303'])).toEqual(['[::1]:8303'])
  })

  it('拒绝不是 host:port 的字符串（空端口 / 缺端口 / 整条 URL / 空白）', () => {
    expect(() => parseServerPingAddresses(['1.2.3.4'])).toThrow()
    expect(() => parseServerPingAddresses(['1.2.3.4:'])).toThrow()
    expect(() => parseServerPingAddresses([':8303'])).toThrow()
    expect(() => parseServerPingAddresses(['https://ddnet.tw/servers'])).toThrow()
    expect(() => parseServerPingAddresses(['  '])).toThrow()
    expect(() => parseServerPingAddresses(['ddnet.tw:abc'])).toThrow()
  })

  it('trim 首尾空白后再校验，且保持数组顺序', () => {
    expect(parseServerPingAddresses([' 1.2.3.4:8303 ', 'ddnet.tw:8303'])).toEqual([
      '1.2.3.4:8303',
      'ddnet.tw:8303'
    ])
  })
})
