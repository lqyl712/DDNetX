import { describe, expect, it } from 'vitest'
import {
  GameLogParser,
  extractServerKey,
  normalizeServerKey
} from '../../src-electron/collector/game-log/parser'

describe('从日志提取 serverKey（W4）', () => {
  it('识别 client: connecting to \'host:port\'（实测格式）', () => {
    expect(
      extractServerKey("2026-12-08 20:37:49 I client: connecting to '118.25.11.154:8313'")
    ).toBe('118.25.11.154:8313')
    // 端口前导零 / host 大写都要规范化，避免同一个服出现两种 key。
    expect(extractServerKey("2026-12-08 20:40:39 I client: connecting to 'DDNet.TW:08303'")).toBe(
      'ddnet.tw:8303'
    )
  })

  it('兼容 server: host:port 形态', () => {
    expect(extractServerKey('2026-12-08 20:37:49 I server: 1.2.3.4:8303')).toBe('1.2.3.4:8303')
  })

  it('无关行返回 null，不猜地址', () => {
    expect(extractServerKey('2026-12-08 20:37:54 I chat/all: Bob: hello')).toBeNull()
    expect(extractServerKey('2026-12-08 20:37:49 I client: connected, sending info')).toBeNull()
    expect(extractServerKey('不是日志行')).toBeNull()
    expect(extractServerKey('')).toBeNull()
  })

  it('结构不合法的地址不产生 key', () => {
    expect(normalizeServerKey('')).toBeNull()
    expect(normalizeServerKey('1.2.3.4')).toBeNull()
    expect(normalizeServerKey('1.2.3.4:')).toBeNull()
    expect(normalizeServerKey(':8303')).toBeNull()
    expect(normalizeServerKey('1.2.3.4:0')).toBeNull()
    expect(normalizeServerKey('1.2.3.4:70000')).toBeNull()
    expect(normalizeServerKey('1.2.3.4:abc')).toBeNull()
    // 协议前缀要剥掉。
    expect(normalizeServerKey('ddnet://1.2.3.4:8303')).toBe('1.2.3.4:8303')
  })
})

describe('GameLogParser 维护跨行 serverKey', () => {
  it('连接行更新 currentServerKey，切换服务器后跟着变', () => {
    const parser = new GameLogParser(null)
    expect(parser.currentServerKey).toBeNull()

    parser.parse("2026-12-08 20:37:49 I client: connecting to '118.25.11.154:8313'")
    expect(parser.currentServerKey).toBe('118.25.11.154:8313')

    parser.parse("2026-12-08 20:40:39 I client: connecting to '114.66.25.213:8298'")
    expect(parser.currentServerKey).toBe('114.66.25.213:8298')
  })

  it('与外部注入的 setServerKey 互不覆盖', () => {
    const parser = new GameLogParser(null)
    parser.setServerKey('9.9.9.9:8303')
    parser.parse("2026-12-08 20:37:49 I client: connecting to '1.2.3.4:8303'")

    // currentServerKey 只反映日志事实；外部注入的 serverKey 仍供 self-join 使用。
    expect(parser.currentServerKey).toBe('1.2.3.4:8303')
    const event = parser.parse('2026-12-08 20:38:00 I client: you entered the game')
    expect(event).toMatchObject({ kind: 'self-join', serverKey: '9.9.9.9:8303' })
  })

  it('没有连接行时保持 null（落库为空串，不伪造）', () => {
    const parser = new GameLogParser(null)
    parser.parse('2026-12-08 20:38:01 I chat/all: Bob: hello')
    expect(parser.currentServerKey).toBeNull()
  })
})
