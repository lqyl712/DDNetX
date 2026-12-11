import type { ChatChannel, ChatMessage, ChatQuery, ChatQueryResult } from '@shared/contracts'
import type { AppDatabase } from './Database'
import type { SettingsService } from './Settings'

/** 单批写入的聊天条目。`at` 是日志外壳的本地时钟文本，可为空。 */
export interface ChatMessageInput {
  at: string
  channel: ChatChannel | string
  name: string
  text: string
  serverKey?: string
}

interface ChatRow extends Record<string, unknown> {
  id: number
  at: string
  at_iso: string
  channel: string
  name: string
  text: string
  server_key: string
  created_at: string
}

/** 默认总行数上限：超过即淘汰最旧的行，避免日志源异常时数据库无限膨胀。 */
export const DEFAULT_CHAT_MAX_ROWS = 50_000

/** chatRetentionDays 的夹紧区间，与 AppSettings 契约一致。 */
const RETENTION_MIN_DAYS = 1
const RETENTION_MAX_DAYS = 90

/** 查询分页上限：一次最多 500 条，防止 IPC 一次拉爆渲染进程。 */
const QUERY_MAX_LIMIT = 500
const QUERY_DEFAULT_LIMIT = 100

/** 合法的日志外壳时间戳：`YYYY/MM/DD HH:MM:SS`（秒可省略）。 */
const LOG_STAMP_PATTERN = /^(\d{4})\/(\d{2})\/(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/

/** 建构造选项：`maxRows` 只用于测试注入小阈值，生产走默认 50000。 */
export interface ChatLogOptions {
  maxRows?: number
}

/**
 * 聊天落库服务（存储层，不含解析）。
 *
 * 与 HistoryService 的分工：History 记关注玩家的事件（默认 90 天），
 * ChatLog 记日志里出现的每一句聊天与服务器消息（默认 7 天）。
 * 两套保留期互相独立，所以 AppSettings 里是两个字段。
 */
export class ChatLogService {
  readonly maxRows: number

  constructor(
    private readonly database: AppDatabase,
    private readonly settings: SettingsService,
    options: ChatLogOptions = {}
  ) {
    this.maxRows = normalizeMaxRows(options.maxRows)
  }

  /**
   * 批量写入，返回实际插入行数。
   *
   * 时间戳容错：`at` 解析失败时 `at_iso` 用 created_at（写库时刻）兜底，
   * 因此本方法**永不抛错**，脏日志也不会让采集管线中断。
   */
  append(batch: ChatMessageInput[]): number {
    if (!Array.isArray(batch) || batch.length === 0) {
      return 0
    }

    let inserted = 0
    this.database.transaction(() => {
      // INSERT OR IGNORE 依赖迁移 v7 的 idx_chat_dedupe(at_iso, channel, name, text)：
      // 同一行日志被 tail 重放（轮转 / 重启 / 手动粘贴）时不再产生重复消息。
      // 索引未建成（可选迁移失败）时退化为普通插入，行为等价于迁移前，不丢数据。
      const statement = this.database.db.prepare(
        `INSERT OR IGNORE INTO chat_messages(at, at_iso, channel, name, text, server_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      for (const item of batch) {
        const rawAt = String(item?.at ?? '').trim()
        const createdAt = new Date().toISOString()
        const atIso = isoFromLogTimestamp(rawAt) ?? createdAt
        const result = statement.run(
          rawAt || createdAt,
          atIso,
          normalizeChannel(item?.channel),
          String(item?.name ?? ''),
          String(item?.text ?? ''),
          String(item?.serverKey ?? ''),
          createdAt
        )
        // 被唯一索引挡掉的重复行不计入 inserted（调用方靠返回值判断实际写入量）。
        inserted += Number(result.changes)
      }
      this.enforceRowCap()
    })
    return inserted
  }

  /**
   * 分页查询。name 大小写不敏感模糊匹配，channel 精确匹配，
   * from/to 走 at_iso 的 ISO 字符串比较（比原始 at 文本可靠）。
   */
  query(q: ChatQuery = {}): ChatQueryResult {
    const where: string[] = []
    const values: Array<string | number> = []

    const name = String(q.name ?? '').trim()
    if (name) {
      where.push("name LIKE ? ESCAPE '\\' COLLATE NOCASE")
      values.push(`%${escapeLike(name)}%`)
    }
    if (q.channel) {
      where.push('channel = ?')
      values.push(q.channel)
    }
    if (q.from) {
      where.push('at_iso >= ?')
      values.push(q.from)
    }
    if (q.to) {
      where.push('at_iso <= ?')
      values.push(q.to)
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number(
      this.database.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM chat_messages ${whereSql}`,
        ...values
      )?.count ?? 0
    )

    const limit = clampLimit(q.limit)
    const offset = clampOffset(q.offset)
    const rows = this.database.all<ChatRow>(
      `SELECT id, at, at_iso, channel, name, text, server_key, created_at
       FROM chat_messages
       ${whereSql}
       ORDER BY at_iso DESC, id DESC
       LIMIT ? OFFSET ?`,
      ...values,
      limit,
      offset
    )

    return { messages: rows.map(mapChatRow), total }
  }

  /**
   * 删除早于 `now - chatRetentionDays` 的消息，返回删除行数。
   *
   * 比较基准是 at_iso 而非 at：at 是游戏本地时钟文本，跨天/跨时区直接比字符串会错。
   */
  purgeExpired(now: Date = new Date()): number {
    const days = this.retentionDays()
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60_000).toISOString()
    const result = this.database.db
      .prepare('DELETE FROM chat_messages WHERE at_iso < ?')
      .run(cutoff)
    return Number(result.changes)
  }

  /** 总量与时间跨度；oldest/newest 为 at_iso（无数据时为 null）。 */
  stats(): { total: number; oldest: string | null; newest: string | null } {
    const row = this.database.get<{ total: number; oldest: string | null; newest: string | null }>(
      'SELECT COUNT(*) AS total, MIN(at_iso) AS oldest, MAX(at_iso) AS newest FROM chat_messages'
    )
    return {
      total: Number(row?.total ?? 0),
      oldest: row?.oldest ? String(row.oldest) : null,
      newest: row?.newest ? String(row.newest) : null
    }
  }

  /** 清空并按 SQLite 语义返回删除行数。 */
  clear(): number {
    const result = this.database.db.prepare('DELETE FROM chat_messages').run()
    return Number(result.changes)
  }

  /** 读保留天数并夹紧到 [1, 90]；设置缺失/异常时回退 7 天。 */
  retentionDays(): number {
    let raw: unknown
    try {
      raw = this.settings.get()?.chatRetentionDays
    } catch {
      return 7
    }
    const value = Number(raw)
    if (!Number.isFinite(value)) {
      return 7
    }
    return Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, Math.trunc(value)))
  }

  /** 超出 maxRows 时删除最旧的行，返回删除行数。 */
  private enforceRowCap(): number {
    const total = Number(
      this.database.get<{ total: number }>('SELECT COUNT(*) AS total FROM chat_messages')?.total ?? 0
    )
    if (total <= this.maxRows) {
      return 0
    }
    const result = this.database.db
      .prepare(
        `DELETE FROM chat_messages WHERE id IN (
           SELECT id FROM chat_messages ORDER BY at_iso ASC, id ASC LIMIT ?
         )`
      )
      .run(total - this.maxRows)
    return Number(result.changes)
  }
}

/**
 * `YYYY/MM/DD HH:MM:SS` → 规范 ISO8601；解析失败返回 null，由调用方兜底。
 *
 * 时区选择：日志写的是**本机时钟**，因此按本地时区解释再转 UTC，
 * 与 DDNet 客户端显示的时间一致；用 UTC 会把跨时区的用户整体偏移。
 * 反查年月日挡掉 Date 会静默溢出的 `02/30` 之类。
 */
export function isoFromLogTimestamp(at: string): string | null {
  const match = LOG_STAMP_PATTERN.exec(String(at ?? '').trim())
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null
  }
  const value = new Date(year, month - 1, day, hour, minute, second, 0)
  if (Number.isNaN(value.getTime())) {
    return null
  }
  if (value.getFullYear() !== year || value.getMonth() !== month - 1 || value.getDate() !== day) {
    return null
  }
  return value.toISOString()
}

/** 未知频道归到 server：宁可归错频道，也不要丢掉内容。 */
function normalizeChannel(channel: unknown): ChatChannel {
  const value = String(channel ?? '').trim().toLowerCase()
  switch (value) {
    case 'all':
    case 'team':
    case 'whisper':
    case 'server':
    case 'client':
      return value
    default:
      return 'server'
  }
}

/** LIKE 转义：把用户输入里的 % _ \\ 变成字面量，避免通配符污染模糊匹配。 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

function clampLimit(limit: number | undefined): number {
  const value = Number(limit)
  if (!Number.isFinite(value)) {
    return QUERY_DEFAULT_LIMIT
  }
  return Math.min(QUERY_MAX_LIMIT, Math.max(1, Math.trunc(value)))
}

function clampOffset(offset: number | undefined): number {
  const value = Number(offset)
  if (!Number.isFinite(value) || value < 0) {
    return 0
  }
  return Math.trunc(value)
}

function normalizeMaxRows(maxRows: number | undefined): number {
  const value = Number(maxRows)
  if (!Number.isFinite(value) || value < 1) {
    return DEFAULT_CHAT_MAX_ROWS
  }
  return Math.trunc(value)
}

function mapChatRow(row: ChatRow): ChatMessage {
  return {
    id: Number(row.id),
    at: String(row.at),
    atIso: String(row.at_iso),
    channel: normalizeChannel(row.channel),
    name: String(row.name),
    text: String(row.text),
    serverKey: String(row.server_key),
    createdAt: String(row.created_at)
  }
}
