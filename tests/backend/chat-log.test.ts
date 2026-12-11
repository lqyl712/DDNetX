import { describe, expect, it } from 'vitest'
import type { AppSettings, ChatChannel } from '@shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import { ChatLogService, DEFAULT_CHAT_MAX_ROWS, isoFromLogTimestamp } from '../../src-electron/services/ChatLog'
import { DEFAULT_SETTINGS } from '../../src-electron/services/Settings'

function settingsStub(overrides: Partial<AppSettings> = {}) {
  const value = { ...DEFAULT_SETTINGS, ...overrides }
  return { get: () => value }
}

function createService(overrides: Partial<AppSettings> = {}, maxRows?: number): {
  database: AppDatabase
  chatLog: ChatLogService
} {
  const database = new AppDatabase(':memory:')
  const chatLog = new ChatLogService(database, settingsStub(overrides) as never, { maxRows })
  return { database, chatLog }
}

function daysAgo(days: number, hours = 0): Date {
  return new Date(Date.now() - days * 24 * 60 * 60_000 - hours * 60 * 60_000)
}

/** 本地时区的 'YYYY/MM/DD HH:MM:SS' 文本，与日志外壳格式一致。 */
function logStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('/') + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

describe('聊天存储与保留期', () => {
  it('append 与 query 往返，字段完整', () => {
    const { database, chatLog } = createService()
    const at = '2026/12/01 21:03:04'

    expect(
      chatLog.append([
        { at, channel: 'all', name: 'Alice', text: 'hello world', serverKey: 'ddnet.tw:8303' },
        { at, channel: 'team', name: 'Bob', text: 'gg', serverKey: 'ddnet.tw:8303' }
      ])
    ).toBe(2)

    const result = chatLog.query({})
    expect(result.total).toBe(2)
    const alice = result.messages.find((message) => message.name === 'Alice')
    expect(alice).toMatchObject({
      at,
      atIso: isoFromLogTimestamp(at),
      channel: 'all',
      name: 'Alice',
      text: 'hello world',
      serverKey: 'ddnet.tw:8303'
    })
    expect(typeof alice?.id).toBe('number')
    expect(alice?.createdAt).toBeTruthy()

    database.close()
  })

  it('at 非法时 at_iso 用 created_at 兜底且不抛错', () => {
    const { database, chatLog } = createService()

    expect(() =>
      chatLog.append([
        { at: 'not-a-timestamp', channel: 'all', name: 'Alice', text: 'x' },
        { at: '', channel: 'all', name: 'Bob', text: 'y' },
        { at: '2026/02/30 10:00:00', channel: 'all', name: 'Carol', text: 'z' }
      ])
    ).not.toThrow()

    const result = chatLog.query({})
    expect(result.total).toBe(3)
    for (const message of result.messages) {
      expect(message.atIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(message.atIso).toBe(message.createdAt)
    }
    expect(isoFromLogTimestamp('not-a-timestamp')).toBeNull()
    expect(isoFromLogTimestamp('2026/02/30 10:00:00')).toBeNull()

    database.close()
  })

  it('purgeExpired 删除 8 天前、保留 6 天内（默认 7 天）', () => {
    const { database, chatLog } = createService()

    chatLog.append([
      { at: logStamp(daysAgo(8)), channel: 'all', name: 'Old', text: '8 天前' },
      { at: logStamp(daysAgo(6)), channel: 'all', name: 'Fresh', text: '6 天前' },
      { at: logStamp(new Date()), channel: 'all', name: 'Now', text: '刚刚' }
    ])

    expect(chatLog.purgeExpired()).toBe(1)
    const remaining = chatLog.query({}).messages.map((message) => message.name)
    expect(remaining.sort()).toEqual(['Fresh', 'Now'])
    expect(chatLog.purgeExpired()).toBe(0)

    database.close()
  })

  it('chatRetentionDays 边界夹紧到 [1, 90]', () => {
    const oneDay = createService({ chatRetentionDays: 1 })
    oneDay.chatLog.append([
      { at: logStamp(daysAgo(2)), channel: 'all', name: 'Old', text: '2 天前' },
      { at: logStamp(daysAgo(0, 1)), channel: 'all', name: 'Fresh', text: '1 小时前' }
    ])
    expect(oneDay.chatLog.retentionDays()).toBe(1)
    expect(oneDay.chatLog.purgeExpired()).toBe(1)
    expect(oneDay.chatLog.query({}).messages.map((message) => message.name)).toEqual(['Fresh'])
    oneDay.database.close()

    // 90 天：8 天前的消息必须保留；越过 90 天才会被删。
    const ninetyDays = createService({ chatRetentionDays: 90 })
    ninetyDays.chatLog.append([
      { at: logStamp(daysAgo(8)), channel: 'all', name: 'Recent', text: '8 天前' },
      { at: logStamp(daysAgo(91)), channel: 'all', name: 'Ancient', text: '91 天前' }
    ])
    expect(ninetyDays.chatLog.retentionDays()).toBe(90)
    expect(ninetyDays.chatLog.purgeExpired()).toBe(1)
    expect(ninetyDays.chatLog.query({}).messages.map((message) => message.name)).toEqual(['Recent'])
    ninetyDays.database.close()

    // 越界值一律夹紧，非法值回退默认 7。
    const clamped = createService({ chatRetentionDays: 0 })
    expect(clamped.chatLog.retentionDays()).toBe(1)
    clamped.database.close()
    const tooBig = createService({ chatRetentionDays: 999 })
    expect(tooBig.chatLog.retentionDays()).toBe(90)
    tooBig.database.close()
    const missing = createService({ chatRetentionDays: Number.NaN })
    expect(missing.chatLog.retentionDays()).toBe(7)
    missing.database.close()
  })

  it('同一玩家多条按 at_iso 倒序返回，并支持 name/channel/时间范围过滤', () => {
    const { database, chatLog } = createService()
    chatLog.append([
      { at: '2026/12/01 10:00:00', channel: 'all', name: 'Alice', text: 'first' },
      { at: '2026/12/01 10:00:05', channel: 'team', name: 'alice', text: 'second' },
      { at: '2026/12/01 10:00:09', channel: 'all', name: 'ALICE', text: 'third' },
      { at: '2026/12/01 10:00:20', channel: 'all', name: 'Bob', text: 'bob' }
    ])

    const all = chatLog.query({ name: 'alice' })
    expect(all.total).toBe(3)
    expect(all.messages.map((message) => message.text)).toEqual(['third', 'second', 'first'])

    const teamOnly = chatLog.query({ name: 'Alice', channel: 'team' as ChatChannel })
    expect(teamOnly.total).toBe(1)
    expect(teamOnly.messages[0].text).toBe('second')

    const fromIso = isoFromLogTimestamp('2026/12/01 10:00:05')!
    const ranged = chatLog.query({ from: fromIso })
    expect(ranged.messages.map((message) => message.text)).toEqual(['bob', 'third', 'second'])

    const paged = chatLog.query({ limit: 2, offset: 1 })
    expect(paged.total).toBe(4)
    expect(paged.messages.map((message) => message.text)).toEqual(['third', 'second'])

    // LIKE 通配符必须被转义，否则 % 会匹配到全部。
    expect(chatLog.query({ name: '%' }).total).toBe(0)

    database.close()
  })

  it('超过行数上限时自动淘汰最旧的行', () => {
    const { database, chatLog } = createService({}, 5)
    expect(chatLog.maxRows).toBe(5)

    for (let index = 0; index < 8; index += 1) {
      chatLog.append([
        {
          at: logStamp(daysAgo(0, 8 - index)),
          channel: 'all',
          name: `P${index}`,
          text: `m${index}`
        }
      ])
    }

    const result = chatLog.query({})
    expect(result.total).toBe(5)
    expect(chatLog.stats().total).toBe(5)
    // 后写入的 5 条（最新时间）留下，最早的 3 条被淘汰。
    expect(result.messages.map((message) => message.name)).toEqual(['P7', 'P6', 'P5', 'P4', 'P3'])
    expect(chatLog.maxRows).toBe(5)
    expect(DEFAULT_CHAT_MAX_ROWS).toBe(50_000)

    database.close()
  })

  it('stats 与 clear 反映真实行数与时间跨度', () => {
    const { database, chatLog } = createService()
    expect(chatLog.stats()).toEqual({ total: 0, oldest: null, newest: null })

    chatLog.append([
      { at: '2026/12/01 10:00:00', channel: 'all', name: 'Alice', text: 'a' },
      { at: '2026/12/02 10:00:00', channel: 'server', name: 'Server', text: 'b' }
    ])

    expect(chatLog.stats()).toEqual({
      total: 2,
      oldest: isoFromLogTimestamp('2026/12/01 10:00:00'),
      newest: isoFromLogTimestamp('2026/12/02 10:00:00')
    })

    expect(chatLog.clear()).toBe(2)
    expect(chatLog.stats()).toEqual({ total: 0, oldest: null, newest: null })

    database.close()
  })

  it('同一行日志被重复写入只落一条（迁移 v7 唯一索引 + INSERT OR IGNORE）', () => {
    const { database, chatLog } = createService()
    const line = { at: '2026/12/01 10:00:00', channel: 'all' as const, name: 'Alice', text: '重放我' }

    expect(chatLog.append([line])).toBe(1)
    // tail 轮转 / 进程重启 / 手动粘贴都可能把同一行再喂一次。
    expect(chatLog.append([line])).toBe(0)
    expect(chatLog.append([line])).toBe(0)

    expect(chatLog.query({}).total).toBe(1)

    // 唯一键是 (at_iso, channel, name, text)：任一字段不同都算新消息。
    expect(chatLog.append([{ ...line, text: '重放我！' }])).toBe(1)
    expect(chatLog.append([{ ...line, channel: 'team' }])).toBe(1)
    expect(chatLog.query({}).total).toBe(3)

    database.close()
  })

  it('迁移 v7 可重入：已存在的库再跑一次去重不报错、不丢数据', () => {
    const { database, chatLog } = createService()
    const uniqueIndexes = database
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_messages'")
      .map((row) => row.name)
    expect(uniqueIndexes).toContain('idx_chat_dedupe')

    chatLog.append([{ at: '2026/12/01 10:00:00', channel: 'all', name: 'Alice', text: 'a' }])
    // 迁移 SQL 必须能在已有数据的库上重复执行（optional 迁移失败会下次重试）。
    expect(() => database.migrate()).not.toThrow()
    expect(chatLog.query({}).total).toBe(1)

    database.close()
  })

  it('空批次返回 0 且未知频道归到 server', () => {
    const { database, chatLog } = createService()
    expect(chatLog.append([])).toBe(0)
    chatLog.append([{ at: '2026/12/01 10:00:00', channel: 'weird', name: 'X', text: 'y' }])
    expect(chatLog.query({}).messages[0].channel).toBe('server')
    database.close()
  })
})
