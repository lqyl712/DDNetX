/**
 * 兼容层：保留既有 Logger API，内部委托给结构化日志器。
 *
 * 为什么保留而不直接换掉：
 *   utils/logger.ts 被 50+ 处 import，签名是 `info(...args: unknown[])`。
 *   一次性改成 `info(msg, fields)` 会波及全部调用点，风险与收益不成比例。
 *   这里把位置参数拼成一条 msg，其余字段走结构化 sink —— 调用点零改动，
 *   立刻获得 JSON Lines + 文件轮转 + traceId + 脱敏。
 *
 * 兼容性保证：
 *   - 未装配 sink 时走 consoleSink，输出仍是单行 JSON（比原来的前缀式更易解析）
 *   - 参数里的 Error 会被展开成 name/message，不再是 `[object Object]`
 *   - debug 仍受 DEBUG 环境变量控制（旧行为）
 */
import { StructuredLogger, consoleSink, type LogSink } from '../kernel/log'
import { activeSink } from '../kernel/log-bootstrap'

/** 把任意数量的参数压成一条可读消息 + 结构化字段。 */
function toMessage(args: unknown[]): { msg: string; fields: Record<string, unknown> } {
  const parts: string[] = []
  const fields: Record<string, unknown> = {}
  let errorIndex = 0

  for (const arg of args) {
    if (arg instanceof Error) {
      // 直接放 Error 实例：sanitizeValue 的 Error 分支会展开成 {name,message,code}
      // 并放行 name/message（诊断信息），避免被脱敏规则误伤。
      const key = errorIndex === 0 ? 'err' : `err${errorIndex}`
      fields[key] = arg
      parts.push(arg.message)
      errorIndex += 1
      continue
    }
    if (typeof arg === 'string') {
      parts.push(arg)
      continue
    }
    if (typeof arg === 'number' || typeof arg === 'boolean') {
      parts.push(String(arg))
      continue
    }
    if (arg === null || arg === undefined) {
      parts.push(String(arg))
      continue
    }
    // 对象：作为 data 字段保留结构，不塞进消息
    fields.data = arg
    parts.push('[data]')
  }

  return { msg: parts.join(' '), fields }
}

/** 兼容旧 API 的日志器。每次 emit 时才取 sink，因此可在运行时装配文件输出。 */
export class Logger {
  private readonly mod: string

  constructor(prefix = 'DDNetX') {
    this.mod = prefix
  }

  info(...args: unknown[]): void {
    this.log('info', args)
  }

  warn(...args: unknown[]): void {
    this.log('warn', args)
  }

  error(...args: unknown[]): void {
    this.log('error', args)
  }

  debug(...args: unknown[]): void {
    // 沿用旧行为：只有 DEBUG 环境变量开启时才输出。
    if (process.env.DEBUG) {
      this.log('debug', args)
    }
  }

  private log(level: 'debug' | 'info' | 'warn' | 'error', args: unknown[]): void {
    const { msg, fields } = toMessage(args)
    // 延迟取 sink：装配前是 console，装配后自动变成 console+文件。
    const sink: LogSink = activeSink()
    const logger = new StructuredLogger(this.mod, { sink, level: 'debug' })
    if (level === 'debug') {
      logger.debug(msg, fields)
    } else if (level === 'info') {
      logger.info(msg, fields)
    } else if (level === 'warn') {
      logger.warn(msg, fields)
    } else {
      logger.error(msg, fields)
    }
  }
}

/** 兼容导出：旧代码可能直接引用 consoleSink。 */
export { consoleSink }
