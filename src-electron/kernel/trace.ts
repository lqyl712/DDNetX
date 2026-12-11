import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'

/** 无 trace 上下文时 currentTraceId() 的返回值。 */
export const NO_TRACE_ID = 'no-trace'

/** traceId 的固定长度（base36 字符数）。 */
export const TRACE_ID_LENGTH = 12

interface TraceContext {
  traceId: string
}

const storage = new AsyncLocalStorage<TraceContext>()

/**
 * 生成 12 位 base36 短 id。
 * 取 9 字节（72 bit）随机熵的 base36 表示低 12 位，实际随机性约 62 bit，
 * 足够区分单机日志中的一次请求链路，又不会把日志行撑长。
 */
export function newTraceId(): string {
  const bytes = randomBytes(9)
  let value = 0n
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte)
  }
  return value.toString(36).padStart(TRACE_ID_LENGTH, '0').slice(-TRACE_ID_LENGTH)
}

/** 读取当前异步上下文的 traceId，没有上下文时返回 'no-trace'。 */
export function currentTraceId(): string {
  return storage.getStore()?.traceId ?? NO_TRACE_ID
}

/**
 * 在指定 traceId 的异步上下文中执行 fn。
 * 未显式传入 traceId 时自动生成；嵌套调用各自拥有独立 traceId，
 * 内层结束后自动回退到外层上下文。
 */
export function runWithTrace<T>(fn: () => Promise<T>, traceId: string = newTraceId()): Promise<T> {
  return storage.run({ traceId }, fn)
}
