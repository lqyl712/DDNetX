import { ZodError } from 'zod'

/** 内核统一错误码枚举。新增错误码只能追加，不得复用已有语义。 */
export const ERROR_CODES = [
  'NET_TIMEOUT',
  'NET_BLOCKED',
  'SCHEMA_MISMATCH',
  'NOT_FOUND',
  'INVALID_INPUT',
  'DB_ERROR',
  'INTERNAL'
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES)

/**
 * 各错误码的默认可重试性：
 * 网络与数据库类错误通常是瞬时的，校验/不存在/内部错误重试无意义。
 */
const RETRYABLE_BY_DEFAULT: Readonly<Record<ErrorCode, boolean>> = {
  NET_TIMEOUT: true,
  NET_BLOCKED: true,
  SCHEMA_MISMATCH: false,
  NOT_FOUND: false,
  INVALID_INPUT: false,
  DB_ERROR: true,
  INTERNAL: false
}

export interface KernelErrorOptions {
  /** 覆盖该错误码的默认可重试性。 */
  retryable?: boolean
  /** 结构化上下文，写日志时请先脱敏。 */
  details?: unknown
  /** 原始异常，便于定位，不参与序列化。 */
  cause?: unknown
}

/**
 * 内核统一异常。
 * 与现有的 utils/result.ts 并存：result.ts 负责 IPC 边界的 Result 包装，
 * 这里只负责错误码与可重试语义，两者互不替换。
 */
export class KernelError extends Error {
  readonly code: ErrorCode
  readonly retryable: boolean
  readonly details?: unknown

  constructor(code: ErrorCode, message: string, opts: KernelErrorOptions = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause })
    this.name = 'KernelError'
    this.code = code
    this.retryable = opts.retryable ?? RETRYABLE_BY_DEFAULT[code] ?? false
    this.details = opts.details
  }
}

/** 判断任意值是否是合法的错误码。 */
export function isErrorCode(v: unknown): v is ErrorCode {
  return typeof v === 'string' && ERROR_CODE_SET.has(v)
}

/** 判断任意值是否是 KernelError 实例。 */
export function isKernelError(v: unknown): v is KernelError {
  return v instanceof KernelError
}

/** 抽取 ZodError 的问题路径，避免把用户输入原值写进日志。 */
function zodDetails(error: ZodError): Array<{ path: string; code: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    code: issue.code
  }))
}

/** 识别各类中断/超时错误（DOMException、fetch AbortController、Node socket 超时）。 */
function isAbortLike(e: unknown): e is Error {
  if (!(e instanceof Error)) {
    return false
  }
  if (e.name === 'AbortError') {
    return true
  }
  const code = (e as { code?: unknown }).code
  return code === 'ABORT_ERR' || code === 'ECONNABORTED' || code === 'ETIMEDOUT'
}

const INVALID_INPUT_MESSAGE = '请求参数校验失败'
const ABORT_MESSAGE = '请求已中断或超时'
const INTERNAL_MESSAGE = '内部错误'

/** 把任意异常归一为 KernelError：ZodError 到 INVALID_INPUT，中断到 NET_TIMEOUT，其余到 INTERNAL。 */
export function toKernelError(e: unknown): KernelError {
  if (e instanceof KernelError) {
    return e
  }

  if (e instanceof ZodError) {
    return new KernelError('INVALID_INPUT', INVALID_INPUT_MESSAGE, {
      retryable: false,
      details: zodDetails(e),
      cause: e
    })
  }

  if (isAbortLike(e)) {
    return new KernelError('NET_TIMEOUT', e.message || ABORT_MESSAGE, {
      retryable: true,
      cause: e
    })
  }

  if (e instanceof Error) {
    return new KernelError('INTERNAL', e.message || INTERNAL_MESSAGE, { cause: e })
  }

  return new KernelError('INTERNAL', typeof e === 'string' ? e : String(e), { cause: e })
}
