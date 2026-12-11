import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, MIGRATIONS } from '../../src-electron/services/Database'
import { openAppDatabase, runIdentityBackfill } from '../../src-electron/services/DatabaseBootstrap'
import { IDENTITY_BACKFILL_META_KEY } from '../../src-electron/services/identity/backfill'

/**
 * W2 收尾：数据库组合根契约。
 *
 * 上一轮把 identity 回填从 Database.migrate() 上移到 AppContext，消除了
 * 「基础设施 → 领域」的反向依赖，但丢掉了「打开旧库即完成迁移 + 回填」的语义。
 * 这里锁死组合根 openAppDatabase 的行为，防止以后又被人删掉。
 */

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn('[database-bootstrap.test] 临时目录清理失败', error)
    }
  }
})

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 造一个停在 v5（身份表还不存在）的旧库，并写入一条关注玩家。 */
function legacyDatabasePath(name = '青沐', clan = 'D'): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-bootstrap-'))
  temporaryDirectories.push(directory)
  const filePath = path.join(directory, 'ddnetx.sqlite3')

  const legacy = new DatabaseSync(filePath)
  legacy.exec(
    'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, ' +
      'checksum TEXT NOT NULL, applied_at TEXT NOT NULL)'
  )
  for (const migration of MIGRATIONS.filter((item) => item.version <= 5)) {
    legacy.exec(migration.sql)
    legacy
      .prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
      .run(migration.version, migration.name, sha256(migration.sql), '2026-01-01T00:00:00.000Z')
  }
  legacy
    .prepare(
      'INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at) ' +
        "VALUES (?, ?, '', '', 1, 'manual', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
    )
    .run(name, clan)
  legacy.close()
  return filePath
}

function metaValue(database: AppDatabase, key: string): string | undefined {
  return database.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', key)?.value
}

describe('组合根 openAppDatabase：打开即迁移 + 回填', () => {
  it('旧库一次打开就完成迁移与回填，不需要调用方额外做什么', () => {
    const filePath = legacyDatabasePath()

    const database = openAppDatabase(filePath)
    expect(
      database.get<{ version: number }>('SELECT MAX(version) AS version FROM schema_migrations')?.version
    ).toBe(MIGRATIONS.at(-1)?.version)
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    expect(metaValue(database, IDENTITY_BACKFILL_META_KEY)).toBe('1')
    database.close()
  })

  it('重复打开是幂等的：不重复回填、旧数据不变', () => {
    const filePath = legacyDatabasePath()
    const first = openAppDatabase(filePath)
    first.close()

    const second = openAppDatabase(filePath)
    expect(
      second.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    expect(
      second.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count
    ).toBe(1)
    second.close()
  })

  it('新库也会写下 empty 标记，避免每次启动重扫', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-bootstrap-new-'))
    temporaryDirectories.push(directory)
    const filePath = path.join(directory, 'ddnetx.sqlite3')

    const database = openAppDatabase(filePath)
    expect(metaValue(database, IDENTITY_BACKFILL_META_KEY)).toBe('empty')
    database.close()
  })
})

describe('AppDatabase 的可注入就绪钩子', () => {
  it('不传 onReady 时只做迁移，不碰领域数据（单元测试可单独验证迁移链）', () => {
    const filePath = legacyDatabasePath()
    const database = new AppDatabase(filePath)

    // 表建好了……
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(0)
    // ……但回填没有发生，也没有标记。
    expect(metaValue(database, IDENTITY_BACKFILL_META_KEY)).toBeUndefined()
    database.close()
  })

  it('onReady 抛错不阻断打开（回填失败不能让应用打不开）', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-bootstrap-fail-'))
    temporaryDirectories.push(directory)
    const filePath = path.join(directory, 'ddnetx.sqlite3')

    const database = new AppDatabase(filePath, {
      onReady: () => {
        throw new Error('回填炸了')
      }
    })
    // 库仍然可用。
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count
    ).toBe(0)
    database.close()
  })

  it('runIdentityBackfill 可直接调用（脚本/诊断复用同一份领域逻辑）', () => {
    const filePath = legacyDatabasePath('小阳', '坏tee')
    const database = new AppDatabase(filePath)
    runIdentityBackfill(database)
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    // 二次调用是空操作。
    runIdentityBackfill(database)
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    database.close()
  })
})
