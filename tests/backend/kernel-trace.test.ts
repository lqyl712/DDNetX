import { describe, expect, it } from 'vitest'
import { NO_TRACE_ID, TRACE_ID_LENGTH, currentTraceId, newTraceId, runWithTrace } from '../../src-electron/kernel/trace'

describe('newTraceId', () => {
  it('生成固定长度的 base36 短 id', () => {
    for (let i = 0; i < 50; i += 1) {
      const id = newTraceId()
      expect(id).toHaveLength(TRACE_ID_LENGTH)
      expect(TRACE_ID_LENGTH).toBe(12)
      expect(id).toMatch(/^[0-9a-z]{12}$/)
    }
  })

  it('连续生成不重复', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 2000; i += 1) {
      ids.add(newTraceId())
    }
    expect(ids.size).toBe(2000)
  })
})

describe('currentTraceId', () => {
  it('没有上下文时返回 no-trace', () => {
    expect(NO_TRACE_ID).toBe('no-trace')
    expect(currentTraceId()).toBe('no-trace')
  })

  it('在 runWithTrace 内返回当前 id，结束后回退', async () => {
    const outerBefore = currentTraceId()
    const seen = await runWithTrace(async () => currentTraceId())

    expect(seen).toMatch(/^[0-9a-z]{12}$/)
    expect(seen).not.toBe(outerBefore)
    expect(currentTraceId()).toBe('no-trace')
  })

  it('支持显式传入 traceId', async () => {
    const id = await runWithTrace(async () => currentTraceId(), 'fixed-trace-1')
    expect(id).toBe('fixed-trace-1')
  })

  it('嵌套调用各自独立，内层结束后回退到外层', async () => {
    const result = await runWithTrace(async () => {
      const outer = currentTraceId()
      const inner = await runWithTrace(async () => currentTraceId())
      const outerAfterInner = currentTraceId()
      return { outer, inner, outerAfterInner }
    })

    expect(result.inner).not.toBe(result.outer)
    expect(result.outerAfterInner).toBe(result.outer)
  })

  it('并发异步链路之间互不串号', async () => {
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    const task = (id: string, wait: number) =>
      runWithTrace(async () => {
        const start = currentTraceId()
        await delay(wait)
        return { start, end: currentTraceId() }
      }, id)

    const [a, b] = await Promise.all([task('trace-a', 20), task('trace-b', 1)])

    expect(a.start).toBe('trace-a')
    expect(a.end).toBe('trace-a')
    expect(b.start).toBe('trace-b')
    expect(b.end).toBe('trace-b')
  })

  it('fn 抛错时异常向外传播，上下文不残留', async () => {
    await expect(
      runWithTrace(async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')

    expect(currentTraceId()).toBe('no-trace')
  })
})
