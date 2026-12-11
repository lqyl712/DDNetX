import { createHash } from 'node:crypto'
import { currentTraceId } from './trace'

/** 结构化日志级别。 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** 一条 JSON Lines 日志记录。 */
export interface LogRecord {
  /** ISO8601 时间戳。 */
  ts: string
  lvl: LogLevel
  mod: string
  trace: string
  msg: string
  /** 统一错误码（见 kernel/errors.ts）。 */
  code?: string
  /** 快照版本号，用于把日志和某次快照对齐。 */
  snap?: number
  /** 耗时（毫秒）。 */
  dur?: number
  [key: string]: unknown
}

/** 日志落地目标。 */
export interface LogSink {
  write(line: string): void
}

export interface StructuredLoggerOptions {
  sink?: LogSink
  level?: LogLevel
  /** 额外的脱敏字段名规则（与默认规则合并）。 */
  redact?: string[]
}

const LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
}

/** 脱敏占位符。 */
export const REDACTED = '<redacted>'

/**
 * 默认脱敏规则：字段名命中即把值替换为 <redacted>。
 * 覆盖玩家名、clan、好友、聊天、令牌、密码、密钥和地址类字段。
 */
export const DEFAULT_REDACT_PATTERN = /name|player|clan|friend|chat|token|password|secret|addr/i

/** 控制台 sink：输出单行 JSON，便于与 JSON Lines 文件日志对齐。 */
export const consoleSink: LogSink = {
  write(line: string): void {
    console.log(line)
  }
}

/** 字段名是否需要脱敏。 */
/**
 * 结构化错误对象的字段名白名单：这些是诊断必需信息，不是用户数据。
 *
 * 为什么需要例外：默认规则把 /name/ 也算敏感（避免玩家名泄漏），
 * 但 Error 的 name 是 "TypeError" 这类类型名，脱敏后反而丢失关键诊断信息。
 */
const STRUCTURED_ERROR_KEYS = new Set(['name', 'message', 'stack'])

/** 判断当前是否在展开 Error 对象（由 sanitizeValue 的 Error 分支设置）。 */
let expandingError = false

function isSensitiveKey(key: string, extra: readonly RegExp[]): boolean {
  if (expandingError && STRUCTURED_ERROR_KEYS.has(key)) {
    return false
  }
  if (DEFAULT_REDACT_PATTERN.test(key)) {
    return true
  }
  return extra.some((pattern) => pattern.test(key))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 把任意值变成可安全 JSON.stringify 的结构：
 * bigint 转字符串、Error 转 {name,message}、函数与 symbol 丢弃、循环引用打标记。
 * 数组和普通对象递归处理，嵌套层同样执行脱敏；其它类实例交给 JSON.stringify 的 toJSON。
 */
function sanitizeValue(value: unknown, seen: WeakSet<object>, redactPatterns: readonly RegExp[]): unknown {
  if (value === null || value === undefined) {
    return value
  }
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return value
  }
  if (type === 'bigint') {
    return (value as bigint).toString()
  }
  if (type === 'function' || type === 'symbol') {
    return undefined
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (value instanceof Error) {
    // 展开 Error 时临时放行 name/message/stack：它们是诊断信息，不是玩家数据。
    const previous = expandingError
    expandingError = true
    try {
      return { name: value.name, message: value.message, code: (value as { code?: unknown }).code }
    } finally {
      expandingError = previous
    }
  }

  const object = value as object
  if (seen.has(object)) {
    return '[circular]'
  }
  seen.add(object)

  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const sanitized = sanitizeValue(item, seen, redactPatterns)
      return sanitized === undefined ? null : sanitized
    })
    seen.delete(object)
    return items
  }

  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (isSensitiveKey(key, redactPatterns)) {
        result[key] = REDACTED
        continue
      }
      const sanitized = sanitizeValue(item, seen, redactPatterns)
      if (sanitized !== undefined) {
        result[key] = sanitized
      }
    }
    seen.delete(object)
    return result
  }

  return value
}

/**
 * 对字段做脱敏 + 可序列化处理。
 * 字段名命中脱敏规则时，值整体替换为 <redacted>（不保留长度、类型等可识别信息）。
 */
export function sanitizeFields(
  fields: Record<string, unknown> | undefined,
  redactPatterns: readonly RegExp[] = []
): Record<string, unknown> {
  if (!fields) {
    return {}
  }
  const seen = new WeakSet<object>()
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (isSensitiveKey(key, redactPatterns)) {
      result[key] = REDACTED
      continue
    }
    const sanitized = sanitizeValue(value, seen, redactPatterns)
    if (sanitized !== undefined) {
      result[key] = sanitized
    }
  }
  return result
}

/**
 * 玩家名的可区分匿名哈希：sha256 十六进制前 8 位。
 * 需要按玩家聚合日志、但又不希望明文落盘时使用。
 */
export function redactPlayerName(name: string): string {
  return createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 8)
}

/**
 * 结构化 JSON Lines 日志器。
 *
 * 与现有 utils/logger.ts（console 前缀式）并存，不影响现有调用方的行为；
 * 迁移完成前两套日志可以同时存在。
 */
export class StructuredLogger {
  private readonly mod: string
  private readonly sink: LogSink
  private readonly level: LogLevel
  private readonly redactPatterns: readonly RegExp[]
  private readonly levelWeight: number

  constructor(mod: string, opts: StructuredLoggerOptions = {}) {
    this.mod = mod
    this.sink = opts.sink ?? consoleSink
    this.level = opts.level ?? 'info'
    this.levelWeight = LEVEL_WEIGHT[this.level]
    this.redactPatterns = (opts.redact ?? []).filter((entry) => entry.length > 0).map((entry) => new RegExp(entry, 'i'))
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.emit('debug', msg, fields)
  }

  info(msg: string, fields?: Record<string, unknown>): void {
    this.emit('info', msg, fields)
  }

  warn(msg: string, fields?: Record<string, unknown>): void {
    this.emit('warn', msg, fields)
  }

  error(msg: string, fields?: Record<string, unknown>): void {
    this.emit('error', msg, fields)
  }

  /** 派生带模块前缀的子日志器，共享 sink/level/脱敏规则。 */
  child(sub: string): StructuredLogger {
    return new StructuredLogger(this.mod ? `${this.mod}.${sub}` : sub, {
      sink: this.sink,
      level: this.level,
      redact: this.redactPatterns.map((pattern) => pattern.source)
    })
  }

  private emit(lvl: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[lvl] < this.levelWeight) {
      return
    }

    const record: LogRecord = {
      ts: new Date().toISOString(),
      lvl,
      mod: this.mod,
      trace: currentTraceId(),
      msg
    }

    const extra = sanitizeFields(fields, this.redactPatterns)
    for (const [key, value] of Object.entries(extra)) {
      if (key === 'ts' || key === 'lvl' || key === 'mod' || key === 'trace' || key === 'msg') {
        continue
      }
      record[key] = value
    }

    const line = this.serialize(record)
    try {
      this.sink.write(line)
    } catch {
      // sink 自身负责容错；这里再兜一层，避免日志故障影响主流程。
    }
  }

  /** 序列化失败时降级为最小可用记录，保证日志器永不抛错。 */
  private serialize(record: LogRecord): string {
    try {
      return JSON.stringify(record)
    } catch {
      return JSON.stringify({
        ts: record.ts,
        lvl: record.lvl,
        mod: record.mod,
        trace: record.trace,
        msg: record.msg,
        serializationError: true
      })
    }
  }
}
