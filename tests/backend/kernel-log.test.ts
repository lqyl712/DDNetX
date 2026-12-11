import { describe, expect, it, vi } from 'vitest'
import { REDACTED, StructuredLogger, consoleSink, redactPlayerName, sanitizeFields } from '../../src-electron/kernel/log'
import type { LogRecord, LogSink } from '../../src-electron/kernel/log'
import { runWithTrace } from '../../src-electron/kernel/trace'

function collector(): { sink: LogSink; lines: string[]; records: () => LogRecord[] } {
  const lines: string[] = []
  return {
    lines,
    sink: { write: (line: string) => lines.push(line) },
    records: () => lines.map((line) => JSON.parse(line) as LogRecord)
  }
}

describe('StructuredLogger 基础字段', () => {
  it('每条记录都带 ts/lvl/mod/trace/msg', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Presence', { sink, level: 'debug' })

    logger.info('刷新服务器列表')

    const [record] = records()
    expect(record.lvl).toBe('info')
    expect(record.mod).toBe('Presence')
    expect(record.trace).toBe('no-trace')
    expect(record.msg).toBe('刷新服务器列表')
    expect(typeof record.ts).toBe('string')
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false)
    expect(record.ts).toContain('T')
  })

  it('trace 字段取自当前异步上下文', async () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Presence', { sink, level: 'debug' })

    await runWithTrace(async () => {
      logger.info('带上下文')
    }, 'trace-abc')

    expect(records()[0].trace).toBe('trace-abc')
  })

  it('code/snap/dur 与自定义字段透传', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Sync', { sink, level: 'debug' })

    logger.error('同步失败', { code: 'NET_TIMEOUT', snap: 42, dur: 1500, servers: 3 })

    const [record] = records()
    expect(record.code).toBe('NET_TIMEOUT')
    expect(record.snap).toBe(42)
    expect(record.dur).toBe(1500)
    expect(record.servers).toBe(3)
  })

  it('保留字段不会被字段参数覆盖', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Guard', { sink, level: 'debug' })

    logger.info('尝试覆盖', { msg: '被忽略', lvl: 'error', mod: 'Fake', trace: 'fake', ts: '0' })

    const [record] = records()
    expect(record.msg).toBe('尝试覆盖')
    expect(record.lvl).toBe('info')
    expect(record.mod).toBe('Guard')
    expect(record.trace).toBe('no-trace')
    expect(record.ts).not.toBe('0')
  })

  it('child 拼接模块名并共享 sink 与级别', () => {
    const { sink, records } = collector()
    const parent = new StructuredLogger('Presence', { sink, level: 'warn' })
    const child = parent.child('poller')

    child.debug('低于级别，应被丢弃')
    child.warn('轮询超时')

    const list = records()
    expect(list).toHaveLength(1)
    expect(list[0].mod).toBe('Presence.poller')
    expect(list[0].lvl).toBe('warn')
  })
})

describe('StructuredLogger 脱敏', () => {
  it('默认规则把敏感字段值替换为 <redacted>', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Security', { sink, level: 'debug' })

    logger.info('登录', {
      name: 'Alice',
      playerName: 'Bob',
      clan: 'AAA',
      friendName: 'Carol',
      chat: '你好',
      token: 'abcdef',
      password: 'p@ss',
      secret: 's3cr3t',
      addr: '1.2.3.4:8303'
    })

    const [record] = records()
    for (const key of ['name', 'playerName', 'clan', 'friendName', 'chat', 'token', 'password', 'secret', 'addr']) {
      expect(record[key]).toBe(REDACTED)
    }
    expect(REDACTED).toBe('<redacted>')
    expect(JSON.stringify(record)).not.toContain('Alice')
    expect(JSON.stringify(record)).not.toContain('1.2.3.4')
  })

  it('非敏感字段保持原值', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Security', { sink, level: 'debug' })

    logger.info('统计', { count: 12, ok: true, ratio: 0.5, tags: ['a'] })

    const [record] = records()
    expect(record.count).toBe(12)
    expect(record.ok).toBe(true)
    expect(record.ratio).toBe(0.5)
    expect(record.tags).toEqual(['a'])
  })

  it('支持追加自定义脱敏规则', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Security', { sink, level: 'debug', redact: ['^session', 'cookie'] })

    logger.info('自定义', { sessionId: 'x', cookieValue: 'y', plain: 'z' })

    const [record] = records()
    expect(record.sessionId).toBe(REDACTED)
    expect(record.cookieValue).toBe(REDACTED)
    expect(record.plain).toBe('z')
  })

  it('嵌套对象里的敏感键也会被脱敏', () => {
    const { sink, records } = collector()
    const logger = new StructuredLogger('Security', { sink, level: 'debug' })

    logger.info('嵌套', { player: { name: 'Alice', score: 10 } })

    const [record] = records()
    // 顶层键命中规则时整体替换
    expect(record.player).toBe(REDACTED)

    const fields = sanitizeFields({ detail: { name: 'Alice', score: 10 } })
    expect(fields.detail).toEqual({ name: REDACTED, score: 10 })
  })

  it('redactPlayerName 返回 8 位 sha256 前缀且稳定可区分', () => {
    const a = redactPlayerName('Alice')
    const b = redactPlayerName('Alice')
    const c = redactPlayerName('Bob')

    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toHaveLength(8)
    expect(a).toMatch(/^[0-9a-f]{8}$/)
    expect(a).not.toContain('Alice')
  })
})

describe('StructuredLogger 级别与容错', () => {
  it('低于级别的日志被丢弃', () => {
    const { sink, lines } = collector()
    const logger = new StructuredLogger('Level', { sink, level: 'warn' })

    logger.debug('d')
    logger.info('i')
    logger.warn('w')
    logger.error('e')

    expect(lines).toHaveLength(2)
    expect(lines.map((line) => JSON.parse(line).lvl)).toEqual(['warn', 'error'])
  })

  it('level=debug 时四个级别全部输出', () => {
    const { sink, lines } = collector()
    const logger = new StructuredLogger('Level', { sink, level: 'debug' })

    logger.debug('d')
    logger.info('i')
    logger.warn('w')
    logger.error('e')

    expect(lines.map((line) => JSON.parse(line).lvl)).toEqual(['debug', 'info', 'warn', 'error'])
  })

  it('每条输出都是合法单行 JSON', () => {
    const { sink, lines } = collector()
    const logger = new StructuredLogger('Json', { sink, level: 'debug' })

    logger.info('多行\n文本', { note: '含 "引号" 与 \\ 反斜杠' })

    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('\n')
    expect(() => JSON.parse(lines[0])).not.toThrow()
  })

  it('循环引用、bigint、函数、Error 都不会让序列化抛错', () => {
    const { sink, lines } = collector()
    const logger = new StructuredLogger('Json', { sink, level: 'debug' })

    const circular: Record<string, unknown> = { a: 1 }
    circular.self = circular

    expect(() =>
      logger.info('异常值', {
        big: 10n,
        fn: () => 1,
        err: new Error('boom'),
        circular
      })
    ).not.toThrow()

    const [record] = lines.map((line) => JSON.parse(line))
    expect(record.big).toBe('10')
    expect(record.fn).toBeUndefined()
    expect(record.err).toEqual({ name: 'Error', message: 'boom' })
    expect(record.circular.self).toBe('[circular]')
    expect(JSON.stringify(record)).toContain('异常值')
  })

  it('sink 抛错不会冒泡到调用方', () => {
    const failing: LogSink = {
      write: () => {
        throw new Error('sink 挂了')
      }
    }
    const logger = new StructuredLogger('Safe', { sink: failing, level: 'debug' })

    expect(() => logger.info('不应抛错')).not.toThrow()
  })

  it('默认 sink 写 console 单行 JSON', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(consoleSink).toBeDefined()
      const logger = new StructuredLogger('Default', { level: 'info' })
      logger.info('默认输出')

      expect(spy).toHaveBeenCalledTimes(1)
      const line = spy.mock.calls[0][0] as string
      expect(JSON.parse(line).msg).toBe('默认输出')
    } finally {
      spy.mockRestore()
    }
  })
})
