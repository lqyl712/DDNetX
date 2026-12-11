import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { LogSink } from './log'

export interface FileSinkOptions {
  /** 日志目录，不存在时递归创建。 */
  dir: string
  /** 文件名前缀，默认 ddnetx。 */
  prefix?: string
  /** 单文件上限（字节），默认 5MB，超出后切 -2、-3 后缀。 */
  maxBytes?: number
  /** 保留天数，默认 7 天，超出由 sweep() 删除。 */
  keepDays?: number
  /** 可注入的时钟，便于测试跨天/跨轮转。 */
  now?: () => Date
}

const DEFAULT_PREFIX = 'ddnetx'
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_KEEP_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

/** 本地日期 YYYY-MM-DD，作为按天分文件的分片键。 */
function dayKey(date: Date): string {
  const year = date.getFullYear()
  const month = `${String(date.getMonth() + 1).padStart(2, '0')}`
  const day = `${String(date.getDate()).padStart(2, '0')}`
  return `${year}-${month}-${day}`
}

/** 当天 0 点的时间戳，用于按天比较新旧。 */
function dayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * 按天轮转的 JSON Lines 文件 sink。
 *
 * 设计要点：
 * - 同步 appendFileSync（日志量小，避免异步写入与退出时丢日志）；
 * - 任何写失败都只 warn 一次，绝不抛错，保证不影响主流程；
 * - 目录懒创建，构造时不产生 IO。
 */
export class RotatingFileSink implements LogSink {
  private readonly dir: string
  private readonly prefix: string
  private readonly maxBytes: number
  private readonly keepDays: number
  private readonly now: () => Date
  private readonly filePattern: RegExp

  private currentDay = ''
  private currentIndex = 1
  private currentSize = 0
  private currentPath = ''
  private dirReady = false
  private warnedFailure = false

  constructor(opts: FileSinkOptions) {
    this.dir = opts.dir
    this.prefix = opts.prefix && opts.prefix.length > 0 ? opts.prefix : DEFAULT_PREFIX
    this.maxBytes = opts.maxBytes && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_BYTES
    this.keepDays = typeof opts.keepDays === 'number' && opts.keepDays >= 0 ? opts.keepDays : DEFAULT_KEEP_DAYS
    this.now = opts.now ?? (() => new Date())
    this.filePattern = new RegExp(
      '^' + this.escapeRegExp(this.prefix) + '-(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?\\.jsonl$'
    )
  }

  /** 追加一行日志；失败静默降级（仅首次 warn）。 */
  write(line: string): void {
    try {
      const payload = line.endsWith('\n') ? line : line + '\n'
      const bytes = Buffer.byteLength(payload, 'utf8')
      this.ensureState(bytes)
      this.ensureDir()
      appendFileSync(this.currentPath, payload, 'utf8')
      this.currentSize += bytes
    } catch (error) {
      this.warnOnce(error)
    }
  }

  /** 删除超过 keepDays 的旧日志文件；失败静默降级。 */
  sweep(): void {
    try {
      if (!existsSync(this.dir)) {
        return
      }
      const cutoff = dayStart(new Date(this.now().getTime() - this.keepDays * DAY_MS))
      for (const entry of readdirSync(this.dir)) {
        const match = this.filePattern.exec(entry)
        if (!match) {
          continue
        }
        const fileDay = dayStart(new Date(match[1] + 'T00:00:00'))
        if (Number.isNaN(fileDay) || fileDay >= cutoff) {
          continue
        }
        try {
          unlinkSync(join(this.dir, entry))
        } catch {
          // 单个文件删不掉不影响其它文件。
        }
      }
    } catch (error) {
      this.warnOnce(error)
    }
  }

  /** 当前正在写入的文件绝对路径，便于排障与测试。 */
  get currentFile(): string {
    return this.currentPath
  }

  private escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  /** 维护「当天 + 当前分片 + 当前大小」状态，必要时切分片。 */
  private ensureState(incomingBytes: number): void {
    const day = dayKey(this.now())
    if (day !== this.currentDay) {
      this.currentDay = day
      this.currentIndex = 1
      this.currentPath = this.pathFor(day, 1)
      this.currentSize = this.sizeOf(this.currentPath)
    }

    if (this.currentSize > 0 && this.currentSize + incomingBytes > this.maxBytes) {
      this.currentIndex += 1
      this.currentPath = this.pathFor(this.currentDay, this.currentIndex)
      this.currentSize = this.sizeOf(this.currentPath)
    }
  }

  private pathFor(day: string, index: number): string {
    const base = index <= 1 ? this.prefix + '-' + day : this.prefix + '-' + day + '-' + index
    return join(this.dir, base + '.jsonl')
  }

  private sizeOf(path: string): number {
    try {
      return existsSync(path) ? statSync(path).size : 0
    } catch {
      return 0
    }
  }

  private ensureDir(): void {
    if (this.dirReady) {
      return
    }
    mkdirSync(this.dir, { recursive: true })
    this.dirReady = true
  }

  private warnOnce(error: unknown): void {
    if (this.warnedFailure) {
      return
    }
    this.warnedFailure = true
    const reason = error instanceof Error ? error.message : String(error)
    console.warn('[RotatingFileSink] 写日志失败，已降级为静默丢弃：' + reason)
  }
}
