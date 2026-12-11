import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppException, toAppError } from '../../src-electron/utils/result'

describe('toAppError', () => {
  it('透传 AppException 的 code/retryable/details', () => {
    const error = new AppException('PLAYER_INDEX_DISABLED', '完整玩家索引尚未启用', true, { hint: 'x' })

    expect(toAppError(error)).toEqual({
      code: 'PLAYER_INDEX_DISABLED',
      message: '完整玩家索引尚未启用',
      retryable: true,
      details: { hint: 'x' }
    })
  })

  it('ZodError 映射为 VALIDATION_ERROR 且脱敏', () => {
    const schema = z.object({ playerName: z.string().min(3) })
    const parsed = schema.safeParse({ playerName: 'ab' })
    expect(parsed.success).toBe(false)

    const appError = toAppError(parsed.error)

    expect(appError.code).toBe('VALIDATION_ERROR')
    expect(appError.retryable).toBe(false)
    expect(appError.message).toBe('请求参数校验失败')
    expect(appError.details).toBeUndefined()
    expect(appError.message).not.toContain('playerName')
    expect(appError.message).not.toContain('String must contain')
  })

  it('普通 Error 映射为 INTERNAL_ERROR', () => {
    expect(toAppError(new Error('boom'))).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'boom',
      retryable: false
    })
  })

  it('非 Error 值映射为 INTERNAL_ERROR 并字符串化', () => {
    expect(toAppError('unexpected')).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'unexpected',
      retryable: false
    })
  })
})
