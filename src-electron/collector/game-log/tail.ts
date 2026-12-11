/**
 * M0-8 日志增量 tail。
 *
 * 设计取舍（照规格）：
 * - 同步 statSync + openSync/readSync，轮询 500ms；**不用 fs.watch**，
 *   Windows 上对"追加写"的通知不可靠，丢事件会导致整段日志丢失。
 * - 首次 start 从**文件末尾**开始，只读新增，不重放历史。
 * - 截断（size < offset）与轮转（size 变小且 mtime 变化）都归零重读。
 * - 单次读上限 maxChunkBytes，防止打开一个几十 MB 的旧日志时同步读卡住主进程；
 *   剩余部分留给下一次轮询。
 * - 不完整尾行留在 pending 里，等换行到了再拼。pending 有上限，超限丢弃最旧部分，
 *   避免客户端写入半行后长时间不再写导致内存无限增长。
 */
import fs from 'node:fs'

export interface LogTailerOptions {
  /** 轮询间隔，默认 500ms。 */
  pollMs?: number
  /** 单次读取上限，默认 256 KB。 */
  maxChunkBytes?: number
  /** 时间源，默认 Date.now（仅用于测试注入）。 */
  now?: () => number
}

export type LogLinesHandler = (lines: string[]) => void

const DEFAULT_POLL_MS = 500
const DEFAULT_MAX_CHUNK_BYTES = 256 * 1024
const MIN_CHUNK_BYTES = 16
/** pending 上限：默认取 4 倍分块大小，防止半行无限堆积。 */
const PENDING_FACTOR = 4

/**
 * 若切点落在 UTF-8 多字节序列中间，返回需要从尾部回退的字节数（0 表示切点安全）。
 * 只回退不超过 3 字节，保证不会把整块数据吐回去。
 */
export function incompleteUtf8TailLength(buf: Buffer, from: number, to: number): number {
  const maxBack = Math.min(4, to - from)
  for (let back = 1; back <= maxBack; back += 1) {
    const byte = buf[to - back]
    if ((byte & 0xc0) === 0x80) {
      continue
    }
    if (byte < 0x80) {
      return 0
    }
    const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2
    return needed > back ? back : 0
  }
  return 0
}

export class LogTailer {
  private readonly file: string
  private readonly pollMs: number
  private readonly maxChunkBytes: number
  private readonly maxPendingChars: number

  private offset = 0
  private pending = ''
  private primed = false
  private lastSize = -1
  private lastMtimeMs = -1
  /** 上一次成功 stat 到的 inode（Windows 上也有值；不可用时为 0）。 */
  private lastIno = -1
  private missing = false

  private handler: LogLinesHandler | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(file: string, opts: LogTailerOptions = {}) {
    this.file = String(file ?? '')
    this.pollMs = Math.max(10, opts.pollMs ?? DEFAULT_POLL_MS)
    this.maxChunkBytes = Math.max(MIN_CHUNK_BYTES, opts.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES)
    this.maxPendingChars = this.maxChunkBytes * PENDING_FACTOR
  }

  /**
   * 开始轮询。重复调用会替换回调并重置定时器，但**不重置 offset**
   * （游戏重启后调用方可能重新 start，不该重放历史）。
   */
  start(onLines: LogLinesHandler): void {
    this.handler = onLines
    if (this.timer !== null) {
      clearInterval(this.timer)
    }
    // 只在第一次 start 定位到文件末尾；重复 start（例如游戏重启后再订阅）
    // 必须沿用 offset，否则会跳掉上次轮询之后、重启之前写入的那些行。
    if (!this.primed) {
      this.prime()
    }
    this.timer = setInterval(() => {
      this.poll()
    }, this.pollMs)
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** 当前已消费到的字节偏移（文件末尾起点）。 */
  getOffset(): number {
    return this.offset
  }

  /** 立即执行一次增量读取。定时器内部调用，测试也可直接调用以获得确定性。 */
  poll(): void {
    if (!this.primed) {
      this.prime()
      return
    }

    let stat: fs.Stats
    try {
      stat = fs.statSync(this.file)
    } catch {
      // 文件**暂时**不存在（轮转窗口 / 客户端正在重建日志）：
      // 只标记 missing，**不动 offset**。
      //
      // 这里曾经直接 resetCursor()（offset=0），后果是：文件消失一小会儿再回来时，
      // 整段旧内容会被当成新内容重放一遍——聊天重复、事件重复、presence 误判。
      // 正确语义是「先等等看」：如果回来的是**同一个文件**，offset 仍然有效；
      // 如果回来的是**新文件**（轮转），由下面的 inode/size 回退检测负责归零。
      this.missing = true
      this.lastSize = -1
      this.lastMtimeMs = -1
      return
    }

    if (!stat.isFile()) {
      return
    }

    const size = stat.size
    const mtimeMs = stat.mtimeMs
    const ino = typeof stat.ino === 'number' ? stat.ino : 0

    // 轮转判定（三种信号，命中任一即归零重读）：
    //   1. 文件曾经缺失后重新出现，且 inode 变了 → 换了一个文件；
    //   2. inode 与上次不同 → 换了一个文件（最可靠的信号，POSIX/Windows 都有）；
    //   3. 尺寸比上次小且 mtime 变了 → 新文件被换上来（inode 不可用时的兜底）。
    //
    // 关键约束：**不能**因为「文件缺失过」就无条件归零——短暂缺失后原文件回来时，
    // offset 必须保留，否则整段重放。也不能因为 size 变小就归零（追加写不会变小，
    // 但截断到更短再写长的情况由下面的 size < offset 单独处理）。
    const rotated =
      (this.lastIno >= 0 && ino !== 0 && ino !== this.lastIno) ||
      (this.lastSize >= 0 && size < this.lastSize && mtimeMs !== this.lastMtimeMs)

    // 文件从缺失中恢复：无论是否换文件都清 missing 标记。
    // inode 拿不到（=0）时无法区分「同一个文件回来」和「换了文件」，
    // 此时保守地按「同一个文件」处理，交给下面的 size < offset 兜底，
    // 避免每轮 poll 都整段重放。
    this.missing = false

    if (rotated) {
      this.resetCursor()
    }

    // 截断：文件变小，offset 必然越界（原地重写同一文件）。
    if (size < this.offset) {
      this.resetCursor()
    }

    this.lastSize = size
    this.lastMtimeMs = mtimeMs
    this.lastIno = ino

    if (size <= this.offset) {
      return
    }

    const wantEnd = Math.min(size, this.offset + this.maxChunkBytes)
    const chunk = this.readChunk(this.offset, wantEnd)
    if (chunk === null) {
      return
    }
    if (chunk.length === 0) {
      return
    }

    this.offset += chunk.length
    this.consume(chunk.toString('utf8'))
  }

  private prime(): void {
    this.primed = true
    this.resetCursor()
    try {
      const stat = fs.statSync(this.file)
      this.lastSize = stat.size
      this.lastMtimeMs = stat.mtimeMs
      this.lastIno = typeof stat.ino === 'number' ? stat.ino : 0
      this.missing = false
      // 从末尾开始：只读 start 之后追加的内容。
      this.offset = stat.size
    } catch {
      this.missing = true
      this.lastSize = -1
      this.lastMtimeMs = -1
      this.lastIno = -1
      this.offset = 0
    }
  }

  private resetCursor(): void {
    this.offset = 0
    this.pending = ''
  }

  /**
   * 读取 [from, to)。切点若落在多字节字符中间，回退几个字节等下次再读，
   * 避免把半个字符解码成替换字符后再也拼不回去。
   */
  private readChunk(from: number, to: number): Buffer | null {
    let fd: number
    try {
      fd = fs.openSync(this.file, 'r')
    } catch {
      return null
    }
    try {
      const length = Math.max(0, to - from)
      if (length === 0) {
        return Buffer.alloc(0)
      }
      const buffer = Buffer.alloc(length)
      let read = 0
      while (read < length) {
        const n = fs.readSync(fd, buffer, read, length - read, from + read)
        if (n <= 0) {
          break
        }
        read += n
      }
      if (read === 0) {
        return Buffer.alloc(0)
      }
      const view = buffer.subarray(0, read)
      // 切点必须落在 UTF-8 字符边界上，否则宁可少读几个字节等下一次。
      const back = incompleteUtf8TailLength(view, 0, read)
      if (back > 0 && read > back) {
        return view.subarray(0, read - back)
      }
      return view
    } finally {
      try {
        fs.closeSync(fd)
      } catch {
        // 忽略关闭失败。
      }
    }
  }

  /** 把新解码的文本并入 pending，按行切分后回调完整行。 */
  private consume(text: string): void {
    if (!text) {
      return
    }
    const joined = this.pending + text
    const parts = joined.split('\n')
    const remainder = parts.pop() ?? ''

    const lines: string[] = []
    for (const part of parts) {
      lines.push(part.endsWith('\r') ? part.slice(0, -1) : part)
    }

    // pending 上限：超限时丢弃最旧的一半，保证不会无限增长。
    if (remainder.length > this.maxPendingChars) {
      this.pending = remainder.slice(remainder.length - this.maxPendingChars)
    } else {
      this.pending = remainder
    }

    if (lines.length === 0) {
      return
    }
    const handler = this.handler
    if (!handler) {
      return
    }
    try {
      handler(lines)
    } catch {
      // 消费方异常不能打断轮询。
    }
  }
}
