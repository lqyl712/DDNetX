import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deflateRawSync } from 'node:zlib'
import { DEFAULT_REDACT_PATTERN, REDACTED } from '../kernel/log'

/** 诊断包输入：全部路径由调用方给出，本模块不自行推导。 */
export interface DiagnosticsOptions {
  paths: { userDataPath: string; logsDir: string; databasePath: string }
  version: string
  /** 已由调用方脱敏的设置快照；本模块原样写入 settings.json。 */
  settings: Record<string, unknown>
}

/** 导出结果：失败时不抛错，而是返回 error 字段。 */
export interface DiagnosticsBundle {
  /** 生成物路径：zip 文件或诊断目录。 */
  path: string
  /** 生成物占用字节数（zip 为文件大小，目录为内部文件字节合计）。 */
  bytes: number
  /** 包内相对路径清单。 */
  files: string[]
  /** 写入失败时的原因；成功时为 undefined。 */
  error?: string
}

/** 只统计行数的表；它们都是本地缓存/历史表，绝不由本模块读取内容。 */
export const DIAGNOSTICS_TABLES = [
  'watch_players',
  'presence_events',
  'player_sessions',
  'finish_events',
  'player_cache',
  'notifications'
] as const

/** 日志收集窗口：最多 7 天、最多 5 MB。 */
const LOG_KEEP_DAYS = 7
const LOG_BUDGET_BYTES = 5 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
const ZIP_LOCAL = 0x04034b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_END = 0x06054b50
const ZIP_UTF8_FLAG = 0x0800
const ZIP_METHOD_STORE = 0
const ZIP_METHOD_DEFLATE = 8
/** 固定 DOS 时间戳（1980-01-01 00:00），让同一份输入产出可复现的字节。 */
const DOS_DATE = 0x21
const DOS_TIME = 0

interface BundleFile {
  name: string
  data: Buffer
}

interface LogSelection {
  entries: BundleFile[]
  count: number
  bytes: number
  truncated: boolean
  dropped: number
}

/**
 * 本地诊断包导出。
 *
 * 隐私边界（硬约束）：
 * - 只写行数，从不读取任何表的行内容；
 * - 日志只保留结构化 JSON 行，且字段名命中脱敏规则又带明文字符串的行整体丢弃；
 * - 全程零网络：不发起任何请求，只做本地文件读写。
 */
export class DiagnosticsService {
  constructor(private readonly options: DiagnosticsOptions) {}

  async export(outputPath?: string): Promise<DiagnosticsBundle> {
    try {
      const target = resolveTarget(outputPath)
      const dbStats = await this.collectDatabaseStats()
      const logs = await collectLogs(this.options.paths.logsDir)
      const meta = await this.buildMeta(dbStats, logs)

      const files: BundleFile[] = [
        { name: 'meta.json', data: toJson(meta) },
        { name: 'settings.json', data: toJson(this.options.settings) },
        { name: 'db-stats.json', data: toJson(dbStats) },
        ...logs.entries,
        { name: 'README.txt', data: Buffer.from(buildReadme(meta), 'utf8') }
      ]

      if (target.mode === 'zip') {
        await mkdir(path.dirname(target.path), { recursive: true })
        const archive = buildZip(files)
        await writeFile(target.path, archive)
        return { path: target.path, bytes: archive.length, files: files.map((file) => file.name) }
      }

      await mkdir(target.path, { recursive: true })
      let bytes = 0
      for (const file of files) {
        const destination = path.join(target.path, ...file.name.split('/'))
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, file.data)
        bytes += file.data.length
      }
      return { path: target.path, bytes, files: files.map((file) => file.name) }
    } catch (error) {
      return { path: '', bytes: 0, files: [], error: describeError(error) }
    }
  }

  private async collectDatabaseStats(): Promise<Record<string, unknown>> {
    const databasePath = this.options.paths.databasePath
    const base: Record<string, unknown> = {
      database: await statSafe(databasePath),
      note: '仅包含各表行数与数据库文件大小，不包含任何表内容。'
    }

    try {
      const opened = openDatabaseForRead(databasePath, base.database as { exists?: boolean })
      if (!opened) {
        return { ...base, available: false, reason: '数据库文件不存在或不可读', rowCounts: {} }
      }

      const { db, mode } = opened
      try {
        const rowCounts: Record<string, number | null> = {}
        for (const table of DIAGNOSTICS_TABLES) {
          rowCounts[table] = countRows(db, table)
        }
        return {
          ...base,
          available: true,
          mode,
          rowCounts,
          schemaVersion: readSchemaVersion(db),
          integrity: quickIntegrity(db)
        }
      } finally {
        db.close()
      }
    } catch (error) {
      return { ...base, available: false, reason: describeError(error), rowCounts: {} }
    }
  }

  private async buildMeta(dbStats: Record<string, unknown>, logs: LogSelection): Promise<Record<string, unknown>> {
    const databaseFile = await statSafe(this.options.paths.databasePath)
    const version = process.versions
    return {
      schema: 1,
      app: { name: 'DDNetX', version: this.options.version },
      runtime: {
        platform: process.platform,
        arch: process.arch,
        electron: version.electron ?? null,
        node: version.node ?? null,
        chrome: version.chrome ?? null,
        v8: version.v8 ?? null
      },
      exportedAt: new Date().toISOString(),
      database: { fileName: path.basename(this.options.paths.databasePath), ...databaseFile },
      logs: {
        files: logs.count,
        bytes: logs.bytes,
        windowDays: LOG_KEEP_DAYS,
        budgetBytes: LOG_BUDGET_BYTES,
        truncated: logs.truncated,
        droppedLines: logs.dropped
      },
      rowCountTables: DIAGNOSTICS_TABLES.length,
      databaseAvailable: dbStats.available === true,
      privacy: {
        excludes: ['玩家名', '聊天内容', '数据库行内容', '账号凭据与令牌'],
        note: '诊断包全部在本机生成，导出过程不发起任何网络请求。'
      }
    }
  }
}

/** 调用方（IPC 层）用的设置脱敏：命中玩家名/好友/令牌等字段名的值替换为占位符。 */
export function redactSettingsForDiagnostics(settings: Record<string, unknown>): Record<string, unknown> {
  const redacted = redactValue(settings)
  return isPlainObject(redacted) ? redacted : {}
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactValue)
  }
  if (!isPlainObject(value)) {
    return value
  }
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    result[key] = DEFAULT_REDACT_PATTERN.test(key) && typeof item === 'string' ? REDACTED : redactValue(item)
  }
  return result
}

function resolveTarget(outputPath?: string): { mode: 'zip' | 'dir'; path: string } {
  const explicit = outputPath?.trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    return resolved.toLowerCase().endsWith('.zip')
      ? { mode: 'zip', path: resolved }
      : { mode: 'dir', path: resolved }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return { mode: 'zip', path: path.join(tmpdir(), 'ddnetx-diagnostics', `ddnetx-diagnostics-${stamp}.zip`) }
}

/**
 * 只读打开数据库。
 * 文件不存在时直接返回 null（绝不新建一个空库），WAL 库在缺 -shm 时只读打开会失败，
 * 此时退回普通打开——但生产代码里只执行 COUNT/PRAGMA，不会写任何数据。
 */
function openDatabaseForRead(
  databasePath: string,
  fileStat: { exists?: boolean } | undefined
): { db: DatabaseSync; mode: 'readonly' | 'readwrite' } | null {
  if (!fileStat?.exists) {
    return null
  }
  let db: DatabaseSync | null = null
  let mode: 'readonly' | 'readwrite' = 'readonly'
  try {
    db = new DatabaseSync(databasePath, { readOnly: true })
  } catch {
    mode = 'readwrite'
    try {
      db = new DatabaseSync(databasePath, { timeout: 1_000 })
    } catch {
      return null
    }
  }
  // 打开成功不代表是可读的库：破坏文件要到第一次读才报错。
  try {
    db.prepare('SELECT count(*) AS total FROM sqlite_master').get()
  } catch {
    db.close()
    return null
  }
  return { db, mode }
}

function countRows(db: DatabaseSync, table: string): number | null {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS total FROM "${table}"`).get() as { total?: unknown } | undefined
    const value = Number(row?.total)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function readSchemaVersion(db: DatabaseSync): number | null {
  try {
    const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as
      | { version?: unknown }
      | undefined
    const value = Number(row?.version)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function quickIntegrity(db: DatabaseSync): string {
  try {
    const row = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined
    const value = row ? Object.values(row)[0] : undefined
    return typeof value === 'string' ? value : 'unknown'
  } catch {
    return 'unknown'
  }
}

async function statSafe(filePath: string): Promise<{ exists: boolean; bytes: number | null }> {
  try {
    const info = await stat(filePath)
    return { exists: info.isFile(), bytes: info.isFile() ? info.size : null }
  } catch {
    return { exists: false, bytes: null }
  }
}

/** 收集最近 7 天内的 jsonl 日志，总量不超过 5 MB；单文件超限时保留尾部。 */
async function collectLogs(logsDir: string): Promise<LogSelection> {
  const empty: LogSelection = { entries: [], count: 0, bytes: 0, truncated: false, dropped: 0 }
  let names: string[]
  try {
    names = await readdir(logsDir)
  } catch {
    return empty
  }

  const cutoff = Date.now() - LOG_KEEP_DAYS * DAY_MS
  const candidates: Array<{ name: string; size: number; mtime: number }> = []
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.jsonl')) {
      continue
    }
    try {
      const info = await stat(path.join(logsDir, name))
      if (!info.isFile() || info.mtimeMs < cutoff) {
        continue
      }
      candidates.push({ name, size: info.size, mtime: info.mtimeMs })
    } catch {
      // 单个文件读不到不影响其它文件。
    }
  }

  candidates.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))

  const entries: BundleFile[] = []
  let budget = LOG_BUDGET_BYTES
  let bytes = 0
  let dropped = 0
  let truncated = false

  for (const candidate of candidates) {
    if (budget <= 0) {
      truncated = true
      break
    }
    const take = Math.min(candidate.size, budget)
    if (take < candidate.size) {
      truncated = true
    }
    if (take <= 0) {
      continue
    }
    let raw: Buffer
    try {
      raw = await readTail(path.join(logsDir, candidate.name), candidate.size, take)
    } catch {
      continue
    }
    budget -= raw.length
    const scrubbed = scrubLogText(raw, take < candidate.size)
    dropped += scrubbed.dropped
    if (scrubbed.data.length === 0) {
      continue
    }
    entries.push({ name: `logs/${candidate.name}`, data: scrubbed.data })
    bytes += scrubbed.data.length
  }

  return { entries, count: entries.length, bytes, truncated, dropped }
}

/** 读取文件尾部 take 个字节；take 等于文件大小时整文件读取。 */
async function readTail(filePath: string, size: number, take: number): Promise<Buffer> {
  if (take >= size) {
    return readFile(filePath)
  }
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(take)
    let filled = 0
    while (filled < take) {
      const { bytesRead } = await handle.read(buffer, filled, take - filled, size - take + filled)
      if (bytesRead <= 0) {
        break
      }
      filled += bytesRead
    }
    return buffer.subarray(0, filled)
  } finally {
    await handle.close()
  }
}

/**
 * 日志行脱敏：只保留可解析的 JSON 对象行，且字段名命中脱敏规则又携带明文字符串的行整体丢弃。
 * 这样即便某个调用方漏用结构化日志器，玩家名也不会进入诊断包。
 */
function scrubLogText(buffer: Buffer, partialHead: boolean): { data: Buffer; dropped: number } {
  let offset = 0
  if (partialHead) {
    const breakIndex = buffer.indexOf(0x0a)
    offset = breakIndex >= 0 ? breakIndex + 1 : buffer.length
  }
  const text = buffer.subarray(offset).toString('utf8')
  const kept: string[] = []
  let dropped = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    if (isSafeLogLine(trimmed)) {
      kept.push(trimmed)
    } else {
      dropped += 1
    }
  }
  const data = kept.length > 0 ? Buffer.from(kept.join('\n') + '\n', 'utf8') : Buffer.alloc(0)
  return { data, dropped }
}

function isSafeLogLine(line: string): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return false
  }
  return isPlainObject(parsed) && !hasSensitiveText(parsed)
}

function hasSensitiveText(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasSensitiveText)
  }
  if (!isPlainObject(value)) {
    return false
  }
  for (const [key, item] of Object.entries(value)) {
    if (DEFAULT_REDACT_PATTERN.test(key) && typeof item === 'string' && item !== REDACTED) {
      return true
    }
    if (hasSensitiveText(item)) {
      return true
    }
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function toJson(value: unknown): Buffer {
  try {
    return Buffer.from(JSON.stringify(value, jsonReplacer, 2) + '\n', 'utf8')
  } catch (error) {
    return Buffer.from(JSON.stringify({ error: describeError(error) }, null, 2) + '\n', 'utf8')
  }
}

function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function buildReadme(meta: Record<string, unknown>): string {
  const app = meta.app as { version?: string } | undefined
  const exportedAt = String(meta.exportedAt ?? '')
  return [
    'DDNetX 诊断包',
    '=============',
    '',
    `应用版本：${app?.version ?? '未知'}`,
    `导出时间：${exportedAt}`,
    '',
    '包里有什么',
    '- meta.json：应用版本、Electron/Node 版本、平台架构、导出时间、数据库文件大小、日志文件数与总字节',
    '- settings.json：应用设置快照（调用方已把玩家名、好友名、令牌等字段脱敏为 <redacted>）',
    '- db-stats.json：各数据表的行数与数据库文件大小',
    `- logs/*.jsonl：最近 ${LOG_KEEP_DAYS} 天内、总计不超过 ${LOG_BUDGET_BYTES / 1024 / 1024} MB 的结构化日志（超出预算时保留最新尾部）`,
    '- README.txt：本说明',
    '',
    '包里没有什么（重要）',
    '- 不含玩家名、不含聊天内容、不含数据库内容：数据库侧只统计行数，不导出任何一行数据',
    '- 不含账号凭据、Cookie、令牌，也不含服务器地址明细',
    '- 不含任何上传行为：整个诊断包在本机生成，导出过程不发起网络请求',
    '',
    '用途',
    '排查启动失败、数据同步异常、更新异常。可直接把本文件（或本目录）作为附件提供给维护者。',
    ''
  ].join('\n')
}

/* ------------------------------------------------------------------ */
/* 最小 ZIP 写入器（store/deflate，ZIP32，无 ZIP64）                     */
/* ------------------------------------------------------------------ */

function buildZip(files: BundleFile[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8')
    const crc = crc32(file.data)
    const deflated = deflateRawSync(file.data, { level: 9 })
    const useDeflate = deflated.length < file.data.length
    const payload = useDeflate ? deflated : file.data
    const method = useDeflate ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORE

    const local = Buffer.alloc(30)
    local.writeUInt32LE(ZIP_LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(ZIP_UTF8_FLAG, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBytes, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(ZIP_CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(ZIP_UTF8_FLAG, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBytes)

    offset += local.length + nameBytes.length + payload.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(ZIP_END, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, end])
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let index = 0; index < data.length; index += 1) {
    crc = (CRC32_TABLE[(crc ^ data[index]) & 0xff] as number) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}
