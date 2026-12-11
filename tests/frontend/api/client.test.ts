import type { AppError, DdnetxApi, Result } from '@shared/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RendererApiError,
  getDdnetxApi,
  getErrorMessage,
  isDdnetxAvailable,
  unwrapResult
} from '@/api/client'

const appError: AppError = {
  code: 'bridge-missing',
  message: '桥接不可用',
  retryable: false
}

describe('api client bridge helpers', () => {
  afterEach(() => {
    delete window.ddnetx
  })

  it('reports the bridge as unavailable when window.ddnetx is missing', () => {
    expect(getDdnetxApi()).toBeNull()
    expect(isDdnetxAvailable()).toBe(false)
  })

  it('returns the injected bridge when present', () => {
    const api = {} as DdnetxApi
    window.ddnetx = api
    expect(getDdnetxApi()).toBe(api)
    expect(isDdnetxAvailable()).toBe(true)
  })
})

describe('unwrapResult', () => {
  it('returns the data on a successful result', async () => {
    const result: Result<number> = { ok: true, data: 42 }
    await expect(unwrapResult(Promise.resolve(result))).resolves.toBe(42)
  })

  it('throws a RendererApiError carrying the error code', async () => {
    const result: Result<number> = { ok: false, error: appError }
    const error = await unwrapResult(Promise.resolve(result)).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(RendererApiError)
    expect((error as RendererApiError).code).toBe('bridge-missing')
    expect((error as RendererApiError).message).toBe('桥接不可用')
  })
})

describe('getErrorMessage', () => {
  it('prefers Error messages and raw strings', () => {
    expect(getErrorMessage(new Error('boom'))).toBe('boom')
    expect(getErrorMessage('plain')).toBe('plain')
  })

  it('falls back to a localized message for unknown values', () => {
    expect(getErrorMessage({ nope: true })).toBe('发生未知错误')
  })
})
