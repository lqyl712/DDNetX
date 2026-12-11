import { ZodError } from 'zod'
import type { AppError, Result } from '@shared/contracts'

const VALIDATION_ERROR_MESSAGE = '请求参数校验失败'

export class AppException extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly details?: unknown

  constructor(code: string, message: string, retryable = false, details?: unknown) {
    super(message)
    this.name = 'AppException'
    this.code = code
    this.retryable = retryable
    this.details = details
  }
}

export function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

export function fail<T>(error: AppError): Result<T> {
  return { ok: false, error }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppException) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      details: error.details
    }
  }

  if (error instanceof ZodError) {
    return {
      code: 'VALIDATION_ERROR',
      message: VALIDATION_ERROR_MESSAGE,
      retryable: false
    }
  }

  if (error instanceof Error) {
    return {
      code: 'INTERNAL_ERROR',
      message: error.message,
      retryable: false
    }
  }

  return {
    code: 'INTERNAL_ERROR',
    message: String(error),
    retryable: false
  }
}

export function asResult<T>(run: () => T | Promise<T>): Promise<Result<T>> {
  return Promise.resolve()
    .then(run)
    .then((data) => ok(data))
    .catch((error: unknown) => fail<T>(toAppError(error)))
}
