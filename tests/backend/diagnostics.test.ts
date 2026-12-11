import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DIAGNOSTICS_TABLES, DiagnosticsService } from '../../src-electron/services/Diagnostics'
import { AppDatabase } from '../../src-electron/services/Database'

const FAKE_PLAYER = 'TestPlayer123'
const FAKE_CHAT = 'gg ez 干掉他们'

let workDir = ''
let userDataPath = ''
let logsDir = ''
let databasePath = ''

/** 用真实迁移建库，再塞一个假玩家与一条聊天，验证产物里都搜不到。 */
function seedDatabase(): AppDatabase {
  const db = new AppDatabase(databasePath)
  db.run(
    `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, '', 'friend', ?, 1, 'manual', ?, ?)`,
    FAKE_PLAYER,
    FAKE_CHAT,
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T00:00:00.000Z'
  )
  for (let index = 0; index < 3; index += 1) {
    db.run(
      'INSERT INTO presence_events(player_name, event_type, state, created_at) VALUES (?, ?, ?, ?)',
      FAKE_PLAYER,
      'state',
      'online',
      `2026-01-0${index + 1}T00:00:00.000Z`
    )
  }
  db.run(
    `INSERT INTO finish_events(player_name, map, finish_time, timestamp, event_key, created_at)
     VALUES (?, 'Kobra 4', 123.45, 1.0, 'k1', '2026-01-01T00:00:00.000Z')`,
    FAKE_PLAYER
  )
  return db
}

function writeLog(name: string, content: string): string {
  mkdirSync(logsDir, { recursive: true })
  const file = join(logsDir, name)
  writeFileSync(file, content, 'utf8')
  return file
}

/** 解析最小 ZIP：返回 名称 -> 解压后内容。 */
function readZip(filePath: string): Map<string, Buffer> {
  const buffer = readFileSync(filePath)
  const endOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  expect(endOffset).toBeGreaterThanOrEqual(0)
  const total = buffer.readUInt16LE(endOffset + 10)
  const centralOffset = buffer.readUInt32LE(endOffset + 16)
  const entries = new Map<string, Buffer>()
  let cursor = centralOffset
  for (let index = 0; index < total; index += 1) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50)
    const method = buffer.readUInt16LE(cursor + 10)
    const compressed = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')

    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const payload = buffer.subarray(dataStart, dataStart + compressed)
    entries.set(name, method === 8 ? inflateRawSync(payload) : Buffer.from(payload))
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function makeService(overrides: { version?: string; settings?: Record<string, unknown> } = {}): DiagnosticsService {
  return new DiagnosticsService({
    paths: { userDataPath, logsDir, databasePath },
    version: overrides.version ?? '1.0.6-test',
    settings: overrides.settings ?? {
      theme: 'dark',
      locale: 'zh-CN',
      identity: { playerName: '<redacted>', clan: '<redacted>', source: 'config' }
    }
  })
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ddnetx-diagnostics-'))
  userDataPath = join(workDir, 'userData')
  logsDir = join(userDataPath, 'logs')
  databasePath = join(userDataPath, 'ddnetx.sqlite3')
  mkdirSync(logsDir, { recursive: true })
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('DiagnosticsService 产出结构', () => {
  it('默认输出单个 zip，含 meta/settings/db-stats/README 与 logs 目录', async () => {
    const db = seedDatabase()
    db.close()
    writeLog(
      'ddnetx-2026-12-08.jsonl',
      [
        JSON.stringify({ ts: '2026-12-08T10:00:00.000Z', lvl: 'info', mod: 'App', trace: 't', msg: '启动完成' }),
        JSON.stringify({ ts: '2026-12-08T10:00:01.000Z', lvl: 'warn', mod: 'Presence', trace: 't', msg: '快照为空' })
      ].join('\n') + '\n'
    )

    const outputPath = join(workDir, 'bundle', 'diag.zip')
    const bundle = await makeService().export(outputPath)

    expect(bundle.error).toBeUndefined()
    expect(bundle.path).toBe(outputPath)
    expect(existsSync(outputPath)).toBe(true)
    expect(bundle.bytes).toBe(statSync(outputPath).size)
    expect(bundle.files).toEqual([
      'meta.json',
      'settings.json',
      'db-stats.json',
      'logs/ddnetx-2026-12-08.jsonl',
      'README.txt'
    ])

    const entries = readZip(outputPath)
    expect([...entries.keys()].sort()).toEqual([...bundle.files].sort())
  })

  it('meta.json 含应用版本、运行时版本、平台与日志统计', async () => {
    const db = seedDatabase()
    db.close()
    writeLog('ddnetx-2026-12-08.jsonl', JSON.stringify({ lvl: 'info', msg: 'a' }) + '\n')

    const outputPath = join(workDir, 'diag.zip')
    const bundle = await makeService({ version: '9.9.9' }).export(outputPath)
    const meta = JSON.parse(readZip(bundle.path).get('meta.json')!.toString('utf8'))

    expect(meta.app).toEqual({ name: 'DDNetX', version: '9.9.9' })
    expect(meta.runtime.platform).toBe(process.platform)
    expect(meta.runtime.node).toBe(process.versions.node)
    expect(meta.runtime).toHaveProperty('electron')
    expect(typeof meta.exportedAt).toBe('string')
    expect(Number.isNaN(Date.parse(meta.exportedAt))).toBe(false)
    expect(meta.database.bytes).toBeGreaterThan(0)
    expect(meta.logs.files).toBe(1)
    expect(meta.logs.bytes).toBeGreaterThan(0)
    expect(meta.logs.windowDays).toBe(7)
    expect(meta.privacy.excludes).toContain('玩家名')
  })

  it('settings.json 原样写入调用方传入的已脱敏设置', async () => {
    const db = seedDatabase()
    db.close()
    const bundle = await makeService({ settings: { theme: 'light', identity: { playerName: '<redacted>' } } }).export(
      join(workDir, 'diag.zip')
    )
    const settings = JSON.parse(readZip(bundle.path).get('settings.json')!.toString('utf8'))
    expect(settings).toEqual({ theme: 'light', identity: { playerName: '<redacted>' } })
  })

  it('README.txt 明确说明包含与不包含的内容', async () => {
    const db = seedDatabase()
    db.close()
    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const readme = readZip(bundle.path).get('README.txt')!.toString('utf8')
    expect(readme).toContain('不含玩家名')
    expect(readme).toContain('不含聊天')
    expect(readme).toContain('不含数据库内容')
    expect(readme).toContain('db-stats.json')
  })
})

describe('DiagnosticsService db-stats.json 只含行数', () => {
  it('记录六张表的行数，且不含任何表内容', async () => {
    const db = seedDatabase()
    db.close()

    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const raw = readZip(bundle.path).get('db-stats.json')!.toString('utf8')
    const stats = JSON.parse(raw)

    expect(stats.available).toBe(true)
    expect(Object.keys(stats.rowCounts).sort()).toEqual([...DIAGNOSTICS_TABLES].sort())
    expect(stats.rowCounts.watch_players).toBe(1)
    expect(stats.rowCounts.presence_events).toBe(3)
    expect(stats.rowCounts.finish_events).toBe(1)
    expect(stats.rowCounts.player_cache).toBe(0)
    expect(stats.rowCounts.notifications).toBe(0)
    expect(stats.rowCounts.player_sessions).toBe(0)

    for (const value of Object.values(stats.rowCounts)) {
      expect(typeof value).toBe('number')
    }
    // 只允许行数与文件元信息：不允许出现任何字符串形式的行内容。
    expect(raw).not.toContain(FAKE_PLAYER)
    expect(raw).not.toContain('Kobra 4')
    expect(raw).not.toContain(FAKE_CHAT)
    expect(Object.keys(stats).sort()).toEqual(
      ['available', 'database', 'integrity', 'mode', 'note', 'rowCounts', 'schemaVersion'].sort()
    )
  })

  it('数据库缺失时不抛错，返回 available=false', async () => {
    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const stats = JSON.parse(readZip(bundle.path).get('db-stats.json')!.toString('utf8'))
    expect(stats.available).toBe(false)
    expect(stats.rowCounts).toEqual({})
    expect(typeof stats.reason).toBe('string')
  })
})

describe('DiagnosticsService 隐私边界', () => {
  it('产物中搜不到假玩家名与聊天内容', async () => {
    const db = seedDatabase()
    db.close()
    // 日志里混入一条带玩家名的行（模拟调用方漏用结构化脱敏）。
    writeLog(
      'ddnetx-2026-12-08.jsonl',
      [
        JSON.stringify({ ts: '2026-12-08T10:00:00.000Z', lvl: 'info', mod: 'App', trace: 't', msg: '启动完成' }),
        JSON.stringify({ lvl: 'info', mod: 'App', playerName: FAKE_PLAYER, msg: '登录' }),
        'plain text line ' + FAKE_PLAYER,
        JSON.stringify({ lvl: 'info', mod: 'App', chat: FAKE_CHAT })
      ].join('\n') + '\n'
    )

    const outputPath = join(workDir, 'diag.zip')
    const bundle = await makeService().export(outputPath)
    const entries = readZip(bundle.path)

    for (const [name, content] of entries) {
      const text = content.toString('utf8')
      expect(text, name).not.toContain(FAKE_PLAYER)
      expect(text, name).not.toContain(FAKE_CHAT)
    }

    const meta = JSON.parse(entries.get('meta.json')!.toString('utf8'))
    expect(meta.logs.droppedLines).toBe(3)

    const log = entries.get('logs/ddnetx-2026-12-08.jsonl')!.toString('utf8')
    expect(log.trim()).toBe(
      JSON.stringify({ ts: '2026-12-08T10:00:00.000Z', lvl: 'info', mod: 'App', trace: 't', msg: '启动完成' })
    )
  })

  it('数据库文件本身不会被复制进诊断包', async () => {
    const db = seedDatabase()
    db.close()
    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    expect(bundle.files.some((name) => name.endsWith('.sqlite3'))).toBe(false)
    expect(bundle.files.some((name) => name.includes('sqlite'))).toBe(false)
  })
})

describe('DiagnosticsService 日志窗口', () => {
  it('超过 5 MB 的日志被截断到预算内，并保留尾部', async () => {
    const db = seedDatabase()
    db.close()

    const line = JSON.stringify({ lvl: 'info', mod: 'Big', msg: 'x'.repeat(180) })
    const lines: string[] = []
    let total = 0
    let index = 0
    while (total < 6 * 1024 * 1024) {
      const entry = JSON.stringify({ lvl: 'info', mod: 'Big', msg: `line-${index}` }) + '\n'
      lines.push(entry)
      total += Buffer.byteLength(entry, 'utf8')
      index += 1
    }
    // 末尾放一个可识别的哨兵行。
    const sentinel = JSON.stringify({ lvl: 'info', mod: 'Big', msg: 'TAIL-SENTINEL' }) + '\n'
    writeLog('ddnetx-2026-12-08.jsonl', lines.join('') + sentinel)

    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const meta = JSON.parse(readZip(bundle.path).get('meta.json')!.toString('utf8'))
    const log = readZip(bundle.path).get('logs/ddnetx-2026-12-08.jsonl')!.toString('utf8')

    expect(meta.logs.truncated).toBe(true)
    expect(Buffer.byteLength(log, 'utf8')).toBeLessThanOrEqual(5 * 1024 * 1024)
    expect(log).toContain('TAIL-SENTINEL')
    // 尾部读取不能从半行开始。
    expect(log.startsWith('{')).toBe(true)
    const parsed = log.trimEnd().split('\n').map((row) => JSON.parse(row))
    expect(parsed.length).toBeGreaterThan(0)
    expect(parsed.every((row) => row.mod === 'Big')).toBe(true)
    void line
  })

  it('超过 7 天的日志不进入诊断包，非 jsonl 文件被忽略', async () => {
    const db = seedDatabase()
    db.close()
    const old = writeLog('ddnetx-2020-01-01.jsonl', JSON.stringify({ msg: 'old' }) + '\n')
    const fresh = writeLog('ddnetx-2026-12-08.jsonl', JSON.stringify({ msg: 'fresh' }) + '\n')
    writeLog('notes.txt', 'ignore me')
    // mtime 归到 8 天前
    const { utimesSync } = await import('node:fs')
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    utimesSync(old, eightDaysAgo, eightDaysAgo)
    void fresh

    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    expect(bundle.files).toContain('logs/ddnetx-2026-12-08.jsonl')
    expect(bundle.files).not.toContain('logs/ddnetx-2020-01-01.jsonl')
    expect(bundle.files).not.toContain('logs/notes.txt')
  })

  it('logs 目录不存在时仍然产出完整诊断包', async () => {
    const db = seedDatabase()
    db.close()
    rmSync(logsDir, { recursive: true, force: true })

    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    expect(bundle.error).toBeUndefined()
    const meta = JSON.parse(readZip(bundle.path).get('meta.json')!.toString('utf8'))
    expect(meta.logs.files).toBe(0)
    expect(meta.logs.bytes).toBe(0)
  })
})

describe('DiagnosticsService 输出形态与容错', () => {
  it('输出路径不是 .zip 时写出目录', async () => {
    const db = seedDatabase()
    db.close()
    writeLog('ddnetx-2026-12-08.jsonl', JSON.stringify({ msg: 'a' }) + '\n')

    const dir = join(workDir, 'bundle-dir')
    const bundle = await makeService().export(dir)

    expect(bundle.error).toBeUndefined()
    expect(bundle.path).toBe(dir)
    expect(statSync(dir).isDirectory()).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['README.txt', 'db-stats.json', 'logs', 'meta.json', 'settings.json'])
    expect(readdirSync(join(dir, 'logs'))).toEqual(['ddnetx-2026-12-08.jsonl'])
    expect(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')).app.version).toBe('1.0.6-test')
    expect(bundle.bytes).toBeGreaterThan(0)
  })

  it('省略输出路径时写到系统临时目录', async () => {
    const db = seedDatabase()
    db.close()
    const bundle = await makeService().export()
    try {
      expect(bundle.error).toBeUndefined()
      expect(bundle.path.toLowerCase().endsWith('.zip')).toBe(true)
      expect(existsSync(bundle.path)).toBe(true)
    } finally {
      rmSync(bundle.path, { force: true })
    }
  })

  it('写入失败不抛错，返回带 error 的结果', async () => {
    const db = seedDatabase()
    db.close()
    // 父路径是个文件 → mkdir/writeFile 必然失败。
    const blocked = join(workDir, 'blocked')
    writeFileSync(blocked, 'not a dir')

    const bundle = await makeService().export(join(blocked, 'diag.zip'))

    expect(bundle.error).toBeTruthy()
    expect(bundle.files).toEqual([])
    expect(bundle.bytes).toBe(0)
  })

  it('数据库被占用/损坏时降级为 available=false 而不是失败', async () => {
    writeFileSync(databasePath, 'this is not a sqlite file')
    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const stats = JSON.parse(readZip(bundle.path).get('db-stats.json')!.toString('utf8'))
    expect(stats.available).toBe(false)
    expect(bundle.error).toBeUndefined()
  })

  it('db-stats 只执行 COUNT：表被删掉时该表返回 null', async () => {
    const db = seedDatabase()
    db.close()
    const raw = new DatabaseSync(databasePath)
    raw.exec('DROP TABLE notifications')
    raw.close()

    const bundle = await makeService().export(join(workDir, 'diag.zip'))
    const stats = JSON.parse(readZip(bundle.path).get('db-stats.json')!.toString('utf8'))
    expect(stats.rowCounts.notifications).toBeNull()
    expect(stats.rowCounts.watch_players).toBe(1)
  })
})
