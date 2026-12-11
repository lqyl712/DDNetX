import { describe, expect, it } from 'vitest'
import {
  buildServerInfoRequest,
  EXTENDED_REQUEST,
  isExtendedResponse,
  parsePingTarget,
  VANILLA_REQUEST
} from '../../src-electron/services/ServerPing'

describe('parsePingTarget', () => {
  it('解析 host:port', () => {
    expect(parsePingTarget('8.163.48.23:8303')).toEqual({
      address: '8.163.48.23:8303',
      host: '8.163.48.23',
      port: 8303
    })
  })

  it('兼容残留的 tw-0.6+udp:// 前缀', () => {
    expect(parsePingTarget('tw-0.6+udp://1.2.3.4:8306')).toEqual({
      address: 'tw-0.6+udp://1.2.3.4:8306',
      host: '1.2.3.4',
      port: 8306
    })
  })

  it('保留主机名形式', () => {
    expect(parsePingTarget('example.com:8303')?.host).toBe('example.com')
  })

  it('拒绝非法地址', () => {
    expect(parsePingTarget('')).toBeNull()
    expect(parsePingTarget('   ')).toBeNull()
    expect(parsePingTarget('nohost')).toBeNull()
    expect(parsePingTarget('host:')).toBeNull()
    expect(parsePingTarget('host:0')).toBeNull()
    expect(parsePingTarget('host:70000')).toBeNull()
    expect(parsePingTarget('host:abc')).toBeNull()
  })
})

describe('扩展服务器信息请求报文', () => {
  it('固定 15 字节：xe + extra_token + reserved + 0xff*4 + gie3 + token', () => {
    const packet = buildServerInfoRequest(0x00)

    expect(packet.length).toBe(15)
    // [0..1] magic "xe"
    expect(packet.subarray(0, 2).toString('ascii')).toBe('xe')
    // [2..3] extra_token，16-bit BE 且非零
    expect(packet.readUInt16BE(2)).toBe(0x0001)
    // [4..5] reserved 必须为 0
    expect(packet.readUInt16BE(4)).toBe(0x0000)
    // [6..9] 0xff padding
    expect([...packet.subarray(6, 10)]).toEqual([0xff, 0xff, 0xff, 0xff])
    // [10..13] vanilla_request "gie3"
    expect(packet.subarray(10, 14).toString('ascii')).toBe('gie3')
    // [14] token
    expect(packet[14]).toBe(0x00)
  })

  it('token 与 extra_token 按字节边界截断写入', () => {
    const packet = buildServerInfoRequest(0x1ff, 0x12345)

    expect(packet[14]).toBe(0xff)
    expect(packet.readUInt16BE(2)).toBe(0x2345)

    const zeroExtra = buildServerInfoRequest(0x7f, 0)
    expect(zeroExtra.readUInt16BE(2)).toBe(0x0000)
  })

  it('与 scripts/probe-diagnose.mjs 的实测报文逐字节一致（token=0, extra=1）', () => {
    // 复刻 E2-PROBE 现场脚本里的构造表达式，确保线上验过的字节没有被改动。
    const verified = Buffer.concat([
      Buffer.from('xe', 'ascii'),
      Buffer.from([(1 >> 8) & 0xff, 1 & 0xff]),
      Buffer.from([0x00, 0x00]),
      Buffer.from([0xff, 0xff, 0xff, 0xff]),
      Buffer.from('gie3', 'ascii'),
      Buffer.from([0 & 0xff])
    ])

    expect(buildServerInfoRequest(0, 1).equals(verified)).toBe(true)
    expect(EXTENDED_REQUEST.equals(verified)).toBe(true)
    expect([...EXTENDED_REQUEST]).toEqual([
      0x78, 0x65, 0x00, 0x01, 0x00, 0x00,
      0xff, 0xff, 0xff, 0xff,
      0x67, 0x69, 0x65, 0x33,
      0x00
    ])
  })

  it('EXTENDED_REQUEST 是 token 0x00 的扩展包', () => {
    expect(EXTENDED_REQUEST.length).toBe(15)
    expect(EXTENDED_REQUEST.equals(buildServerInfoRequest(0x00))).toBe(true)
    expect(EXTENDED_REQUEST.subarray(0, 2).toString('ascii')).toBe('xe')
  })

  it('VANILLA_REQUEST 保留为 9 字节旧格式（已弃用，仅作对照）', () => {
    expect(VANILLA_REQUEST.length).toBe(9)
    expect([...VANILLA_REQUEST.subarray(0, 4)]).toEqual([0xff, 0xff, 0xff, 0xff])
    expect(VANILLA_REQUEST.subarray(4, 8).toString('ascii')).toBe('gie3')
    expect(VANILLA_REQUEST[8]).toBe(0x00)
    // 旧包不含 xe magic，这是它被服务器忽略的直接原因（E2-PROBE.md）。
    expect(VANILLA_REQUEST.subarray(0, 2).toString('ascii')).not.toBe('xe')
  })
})

describe('扩展响应校验', () => {
  function response(tail = Buffer.from([0x00, 0x01, 0x02])): Buffer {
    return Buffer.concat([
      Buffer.alloc(10, 0xff),
      Buffer.from('iext', 'ascii'),
      tail
    ])
  }

  it('10 字节 0xff padding + iext 即为合法回包', () => {
    expect(isExtendedResponse(response())).toBe(true)
    // 实测响应平均 357 字节，含玩家列表。
    expect(isExtendedResponse(response(Buffer.alloc(343, 0x41)))).toBe(true)
  })

  it('过短的回包被拒绝', () => {
    expect(isExtendedResponse(Buffer.alloc(0))).toBe(false)
    expect(isExtendedResponse(Buffer.from('iext', 'ascii'))).toBe(false)
    expect(isExtendedResponse(Buffer.alloc(14, 0xff))).toBe(false)
  })

  it('padding 非 0xff 或魔数不是 iext 时被拒绝', () => {
    const badPadding = response()
    badPadding[3] = 0x00
    expect(isExtendedResponse(badPadding)).toBe(false)

    const badMagic = Buffer.concat([
      Buffer.alloc(10, 0xff),
      Buffer.from('gie3', 'ascii'),
      Buffer.from([0x00])
    ])
    expect(isExtendedResponse(badMagic)).toBe(false)
  })

  it('vanilla 形态的回包不被当作扩展响应', () => {
    expect(isExtendedResponse(VANILLA_REQUEST)).toBe(false)
  })
})
