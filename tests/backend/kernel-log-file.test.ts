import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RotatingFileSink } from '../../src-electron/kernel/log-file'
import { StructuredLogger } from '../../src-electron/kernel/log'

let workDir = ''

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'ddnetx-log-'))
}

function readLines(path: string): string[] {
  return readFileSync(path, 'utf8').trimEnd().split('\n')
}

beforeEach(() => {
  workDir = tempDir()
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('RotatingFileSink 按天分文件', () => {
  it('文件名带本地日期 YYYY-MM-DD', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, now: () => new Date(2026, 0, 15, 9, 30, 0) })

    sink.write('{"msg":"a"}')

    const files = readdirSync(dir)
    expect(files).toEqual(['ddnetx-2026-01-15.jsonl'])
    expect(readLines(join(dir, files[0]))).toEqual(['{"msg":"a"}'])
    expect(sink.currentFile.endsWith('ddnetx-2026-01-15.jsonl')).toBe(true)
  })

  it('目录不存在时递归创建', () => {
    const dir = join(workDir, 'a', 'b', 'c')
    const sink = new RotatingFileSink({ dir, prefix: 'app', now: () => new Date(2026, 0, 15) })

    sink.write('x')

    expect(statSync(dir).isDirectory()).toBe(true)
    expect(readdirSync(dir)).toEqual(['app-2026-01-15.jsonl'])
  })

  it('跨天后写入新文件', () => {
    const dir = join(workDir, 'logs')
    let current = new Date(2026, 0, 15, 23, 59, 0)
    const sink = new RotatingFileSink({ dir, now: () => current })

    sink.write('day1')
    current = new Date(2026, 0, 16, 0, 1, 0)
    sink.write('day2')

    expect(readdirSync(dir).sort()).toEqual(['ddnetx-2026-01-15.jsonl', 'ddnetx-2026-01-16.jsonl'])
    expect(readFileSync(join(dir, 'ddnetx-2026-01-15.jsonl'), 'utf8').trim()).toBe('day1')
    expect(readFileSync(join(dir, 'ddnetx-2026-01-16.jsonl'), 'utf8').trim()).toBe('day2')
  })

  it('行尾换行不会重复追加', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, now: () => new Date(2026, 0, 15) })

    sink.write('a\n')
    sink.write('b')

    expect(readLines(join(dir, 'ddnetx-2026-01-15.jsonl'))).toEqual(['a', 'b'])
  })
})

describe('RotatingFileSink 超限切分', () => {
  it('单文件超过 maxBytes 后切到 -2、-3 后缀', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, maxBytes: 100, now: () => new Date(2026, 0, 15) })

    const line = 'x'.repeat(59)
    sink.write(line)
    sink.write(line)
    sink.write(line)

    const files = readdirSync(dir).sort()
    expect(files).toEqual(['ddnetx-2026-01-15-2.jsonl', 'ddnetx-2026-01-15-3.jsonl', 'ddnetx-2026-01-15.jsonl'])
    expect(readLines(join(dir, 'ddnetx-2026-01-15.jsonl'))).toHaveLength(1)
    expect(readLines(join(dir, 'ddnetx-2026-01-15-2.jsonl'))).toHaveLength(1)
    expect(readLines(join(dir, 'ddnetx-2026-01-15-3.jsonl'))).toHaveLength(1)
  })

  it('单个超大行不会陷入无限切分，仍然写入', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, maxBytes: 10, now: () => new Date(2026, 0, 15) })

    sink.write('y'.repeat(50))

    expect(readdirSync(dir)).toEqual(['ddnetx-2026-01-15.jsonl'])
    expect(readFileSync(join(dir, 'ddnetx-2026-01-15.jsonl'), 'utf8').trim()).toHaveLength(50)
  })

  it('新的一天从 -1 重新开始编号', () => {
    const dir = join(workDir, 'logs')
    let current = new Date(2026, 0, 15)
    const sink = new RotatingFileSink({ dir, maxBytes: 100, now: () => current })

    const line = 'z'.repeat(59)
    sink.write(line)
    sink.write(line)
    current = new Date(2026, 0, 16)
    sink.write(line)

    expect(readdirSync(dir).sort()).toEqual([
      'ddnetx-2026-01-15-2.jsonl',
      'ddnetx-2026-01-15.jsonl',
      'ddnetx-2026-01-16.jsonl'
    ])
  })
})

describe('RotatingFileSink sweep', () => {
  it('删除超过 keepDays 的旧文件，保留窗口内文件', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, keepDays: 7, now: () => new Date(2026, 0, 15, 12, 0, 0) })
    sink.write('today')

    const stale = ['ddnetx-2026-01-01.jsonl', 'ddnetx-2026-01-07.jsonl', 'ddnetx-2025-12-31.jsonl']
    for (const name of stale) {
      writeFileSync(join(dir, name), 'old\n')
    }
    writeFileSync(join(dir, 'ddnetx-2026-01-08.jsonl'), 'edge\n')
    writeFileSync(join(dir, 'other.log'), 'ignore\n')

    sink.sweep()

    const remaining = readdirSync(dir).sort()
    expect(remaining).toEqual(['ddnetx-2026-01-08.jsonl', 'ddnetx-2026-01-15.jsonl', 'other.log'])
    for (const name of stale) {
      expect(remaining).not.toContain(name)
    }
  })

  it('目录不存在时 sweep 安全返回', () => {
    const sink = new RotatingFileSink({ dir: join(workDir, 'missing'), keepDays: 1 })
    expect(() => sink.sweep()).not.toThrow()
  })
})

describe('RotatingFileSink 容错', () => {
  it('写失败不抛错，且 console.warn 只出现一次', () => {
    const blocked = join(workDir, 'blocked')
    writeFileSync(blocked, 'i am a file')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const sink = new RotatingFileSink({ dir: join(blocked, 'logs'), now: () => new Date(2026, 0, 15) })

      expect(() => sink.write('a')).not.toThrow()
      expect(() => sink.write('b')).not.toThrow()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('RotatingFileSink')
    } finally {
      warn.mockRestore()
    }
  })

  it('与 StructuredLogger 组合后落盘为可解析的 JSON Lines', () => {
    const dir = join(workDir, 'logs')
    const sink = new RotatingFileSink({ dir, now: () => new Date(2026, 0, 15) })
    const logger = new StructuredLogger('App', { sink, level: 'debug' })

    logger.info('启动完成', { dur: 12 })
    logger.warn('降级', { code: 'NET_BLOCKED' })

    const [file] = readdirSync(dir)
    const records = readLines(join(dir, file)).map((line) => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({ lvl: 'info', mod: 'App', msg: '启动完成', dur: 12 })
    expect(records[1]).toMatchObject({ lvl: 'warn', code: 'NET_BLOCKED' })
    expect(records[0].trace).toBe('no-trace')
  })
})
