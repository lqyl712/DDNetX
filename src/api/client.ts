import type { AppError, DdnetxApi, Result } from '@shared/contracts'
import i18n from '@/i18n'

export class RendererApiError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly details?: unknown

  constructor(error: AppError) {
    super(error.message)
    this.name = 'RendererApiError'
    this.code = error.code
    this.retryable = error.retryable
    this.details = error.details
  }
}

export function getDdnetxApi(): DdnetxApi | null {
  return window.ddnetx ?? null
}

export function isDdnetxAvailable(): boolean {
  return getDdnetxApi() !== null
}

export async function unwrapResult<T>(result: Promise<Result<T>>): Promise<T> {
  const resolved = await result
  if (!resolved.ok) {
    throw new RendererApiError(resolved.error)
  }
  return resolved.data
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  return i18n.global.t('state.unknownError')
}
