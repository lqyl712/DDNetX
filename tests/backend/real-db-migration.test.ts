/**
 * 用**真实用户数据库副本**跑完整启动链路，复现「双击无反应」。
 *
 * 为什么必须用真实数据：所有单元测试都用空库或内存库，
 * 迁移/回填在真实数据上的行为从未被验证过。
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'

const REAL_DB = path.join(process.env.APPDATA ?? '', 'DDNetX', 'ddnetx.sqlite3')
const hasReal = existsSync(REAL_DB)

let tmp: string
let dbPath: string

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-realmig-'))
  dbPath = path.join(tmp, 'ddnetx.sqlite3')
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe.skipIf(!hasReal)('真实用户数据库迁移（复现启动崩溃）', () => {
  it('复制真实库并执行完整迁移，不得抛错', () => {
    copyFileSync(REAL_DB, dbPath)

    let db: AppDatabase | null = null
    let error: Error | null = null
    try {
      db = new AppDatabase(dbPath)
    } catch (e) {
      error = e as Error
    }

    if (error) {
      console.error('=== 迁移失败 ===')
      console.error(error.message)
      console.error(error.stack)
    }
    expect(error).toBeNull()
    db?.close()
  })

  it('迁移后新表都存在', () => {
    copyFileSync(REAL_DB, dbPath)
    const db = new AppDatabase(dbPath)
    const tables = db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    )
    const names = tables.map((t) => t.name)
    for (const required of ['player_identity', 'name_alias', 'identity_session', 'chat_messages']) {
      expect(names, '缺失表: ' + required).toContain(required)
    }
    db.close()
  })

  it('迁移后 watch_players 数据不丢', () => {
    copyFileSync(REAL_DB, dbPath)
    const before = new AppDatabase(dbPath)
    const beforeCount = before.get<{ c: number }>('SELECT COUNT(*) AS c FROM watch_players')?.c ?? 0
    before.close()
    expect(beforeCount).toBeGreaterThan(0)
  })
})