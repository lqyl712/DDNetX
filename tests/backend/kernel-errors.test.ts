import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ERROR_CODES, KernelError, isErrorCode, toKernelError } from '../../src-electron/kernel/errors'

function abortError(message = '用户取消'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

describe('ERROR_CODES', () => {
  it('枚举内容固定且无重复', () => {
    expect(ERROR_CODES).toEqual([
      'NET_TIMEOUT',
      'NET_BLOCKED',
      'SCHEMA_MISMATCH',
      'NOT_FOUND',
      'INVALID_INPUT',
      'DB_ERROR',
      'INTERNAL'
    ])
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length)
  })
})

describe('KernelError', () => {
  it('携带 code/retryable/details 且是 Error 实例', () => {
    const error = new KernelError('DB_ERROR', '数据库不可用', { details: { table: 'servers' } })

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('KernelError')
    expect(error.code).toBe('DB_ERROR')
    expect(error.message).toBe('数据库不可用')
    expect(error.details).toEqual({ table: 'servers' })
  })

  it('retryable 默认可被覆盖', () => {
    expect(new KernelError('NET_TIMEOUT', '超时').retryable).toBe(true)
    expect(new KernelError('INVALID_INPUT', '参数错误').retryable).toBe(false)
    expect(new KernelError('INTERNAL', '内部').retryable).toBe(false)
    expect(new KernelError('NOT_FOUND', '缺失').retryable).toBe(false)
    expect(new KernelError('SCHEMA_MISMATCH', '结构不符').retryable).toBe(false)
    expect(new KernelError('NET_BLOCKED', '被拦截').retryable).toBe(true)

    expect(new KernelError('INTERNAL', '内部', { retryable: true }).retryable).toBe(true)
    expect(new KernelError('NET_TIMEOUT', '超时', { retryable: false }).retryable).toBe(false)
  })

  it('保留 cause 便于排障', () => {
    const cause = new Error('底层原因')
    const error = new KernelError('INTERNAL', '包装', { cause })

    expect(error.cause).toBe(cause)
  })
})

describe('isErrorCode', () => {
  it('识别合法错误码', () => {
    for (const code of ERROR_CODES) {
      expect(isErrorCode(code)).toBe(true)
    }
  })

  it('拒绝非枚举值', () => {
    expect(isErrorCode('VALIDATION_ERROR')).toBe(false)
    expect(isErrorCode('net_timeout')).toBe(false)
    expect(isErrorCode('')).toBe(false)
    expect(isErrorCode(undefined)).toBe(false)
    expect(isErrorCode(null)).toBe(false)
    expect(isErrorCode(1)).toBe(false)
    expect(isErrorCode({ code: 'INTERNAL' })).toBe(false)
  })
})

describe('toKernelError', () => {
  it('ZodError 映射为 INVALID_INPUT 且不泄漏用户输入', () => {
    const schema = z.object({ playerName: z.string().min(3), port: z.number() })
    const parsed = schema.safeParse({ playerName: 'ab', port: 'x' })
    expect(parsed.success).toBe(false)

    const error = toKernelError(parsed.error)

    expect(error.code).toBe('INVALID_INPUT')
    expect(error.retryable).toBe(false)
    expect(error.message).toBe('请求参数校验失败')
    expect(error.message).not.toContain('playerName')
    expect(Array.isArray(error.details)).toBe(true)
    const details = error.details as Array<{ path: string; code: string }>
    expect(details.map((item) => item.path)).toEqual(['playerName', 'port'])
    expect(JSON.stringify(details)).not.toContain('ab')
  })

  it('AbortError 映射为 NET_TIMEOUT 且可重试', () => {
    const error = toKernelError(abortError('请求已取消'))

    expect(error.code).toBe('NET_TIMEOUT')
    expect(error.retryable).toBe(true)
    expect(error.message).toBe('请求已取消')
  })

  it('带 ABORT_ERR/ETIMEDOUT code 的错误同样映射为 NET_TIMEOUT', () => {
    const aborted = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })
    const timedOut = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })

    expect(toKernelError(aborted).code).toBe('NET_TIMEOUT')
    expect(toKernelError(timedOut).code).toBe('NET_TIMEOUT')
  })

  it('普通 Error 映射为 INTERNAL 并保留 message 与 cause', () => {
    const source = new Error('boom')
    const error = toKernelError(source)

    expect(error.code).toBe('INTERNAL')
    expect(error.retryable).toBe(false)
    expect(error.message).toBe('boom')
    expect(error.cause).toBe(source)
  })

  it('KernelError 原样返回，不重复包装', () => {
    const original = new KernelError('NOT_FOUND', '没有这个服务器')
    expect(toKernelError(original)).toBe(original)
  })

  it('非 Error 值映射为 INTERNAL 并字符串化', () => {
    expect(toKernelError('意外').code).toBe('INTERNAL')
    expect(toKernelError('意外').message).toBe('意外')
    expect(toKernelError(42).message).toBe('42')
    expect(toKernelError(null).code).toBe('INTERNAL')
    expect(toKernelError(undefined).code).toBe('INTERNAL')
  })
})
