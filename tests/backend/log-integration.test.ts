/**
 * 日志装配集成测试：验证旧 Logger API 现在真的产出结构化 JSON Lines + 文件 + traceId。
 *
 * 背景：kernel/log.ts / log-file.ts / trace.ts 写完后一直没有接入产品，
 * 所有 logger.info() 仍然是 console 前缀式，traceId 恒为 'no-trace'。
 * 本文件验证装配确实生效。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '../../src-electron/utils/logger'
import { installLogSink, isLogSinkInstalled, sweepLogFiles } from '../../src-electron/kernel/log-bootstrap'
import { runWithTrace, currentTraceId, NO_TRACE_ID } from '../../src-electron/kernel/trace'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-logint-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(tmp, { recursive: true, force: true })
})

function readLogContent(): string {
  const files = readdirSync(tmp).filter((f) => f.endsWith('.jsonl'))
  return files.map((f) => readFileSync(path.join(tmp, f), 'utf8')).join('')
}

describe('日志装配', () => {
  it('装配后 Logger 输出 JSON Lines 到文件', () => {
    installLogSink({ dir: tmp, prefix: 'test' })
    expect(isLogSinkInstalled()).toBe(true)

    // console 输出在测试里很吵，屏蔽掉
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const logger = new Logger('TestMod')
    logger.info('hello world')

    const content = readLogContent()
    expect(content).toContain('hello world')
    // 每行必须是合法 JSON
    const lines = content.split('\n').filter((l) => l.trim())
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow()
    }
  })

  it('日志记录包含 ts / lvl / mod / trace / msg 五个必需字段', () => {
    installLogSink({ dir: tmp, prefix: 'test' })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    new Logger('MyModule').warn('something odd')

    const line = readLogContent().split('\n').filter((l) => l.trim())[0]
    const record = JSON.parse(line)
    expect(record.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(record.lvl).toBe('warn')
    expect(record.mod).toBe('MyModule')
    expect(record.trace).toBe(NO_TRACE_ID)
    expect(record.msg).toBe('something odd')
  })

  it('Error 参数被展开成结构而不是 [object Object]', () => {
    installLogSink({ dir: tmp, prefix: 'test' })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    new Logger('ErrMod').error('failed', new Error('boom'))

    const record = JSON.parse(readLogContent().split('\n').filter((l) => l.trim())[0])
    expect(record.msg).toContain('failed')
    expect(record.msg).toContain('boom')
    expect(record.err).toBeDefined()
    expect(record.err.name).toBe('Error')
    expect(record.err.message).toBe('boom')
  })

  it('对象参数走 data 字段，不污染消息', () => {
    installLogSink({ dir: tmp, prefix: 'test' })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    new Logger('ObjMod').info('state', { count: 3, ready: true })

    const record = JSON.parse(readLogContent().split('\n').filter((l) => l.trim())[0])
    expect(record.msg).toBe('state [data]')
    expect(record.data).toEqual({ count: 3, ready: true })
  })
})

describe('traceId 贯通', () => {
  it('runWithTrace 内的日志自动带上同一个 traceId', async () => {
    installLogSink({ dir: tmp, prefix: 'test' })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const logger = new Logger('TraceMod')
    let captured = ''
    await runWithTrace(async () => {
      captured = currentTraceId()
      logger.info('inside trace')
    })

    expect(captured).not.toBe(NO_TRACE_ID)
    expect(captured).toHaveLength(12)

    const record = JSON.parse(readLogContent().split('\n').filter((l) => l.trim())[0])
    expect(record.trace).toBe(captured)
  })

  it('不同 trace 上下文互不串扰', async () => {
    const ids: string[] = []
    await runWithTrace(async () => { ids.push(currentTraceId()) })
    await runWithTrace(async () => { ids.push(currentTraceId()) })
    expect(ids[0]).not.toBe(ids[1])
  })
})

describe('日志文件轮转与清理', () => {
  it('sweepLogFiles 不抛错（未装配时也安全）', () => {
    expect(() => sweepLogFiles()).not.toThrow()
  })

  it('按天分文件命名', () => {
    installLogSink({ dir: tmp, prefix: 'ddnetx' })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    new Logger('FileMod').info('write something')

    const files = readdirSync(tmp)
    const logFile = files.find((f) => f.endsWith('.jsonl'))
    expect(logFile).toBeDefined()
    expect(logFile).toMatch(/^ddnetx-\d{4}-\d{2}-\d{2}/)
  })
})
