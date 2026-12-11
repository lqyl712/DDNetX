import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, MIGRATIONS } from '../../src-electron/services/Database'
import { openAppDatabase } from '../../src-electron/services/DatabaseBootstrap'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    try {
      // Windows 上 WAL/-shm 句柄偶尔还没释放（断言失败路径尤其容易漏 close），
      // 用 maxRetries 重试几次；重试仍失败说明是真问题，让它抛出来而不是静默吞掉。
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      // 临时目录残留不影响断言结果，但必须留下痕迹，避免掩盖真正的句柄泄漏。
      console.warn('[migration.test] 临时目录清理失败', error)
    }
  }
})

function sha256(value: string): string {
  // 与 Database.ts 内部实现一致（迁移记录的 checksum 算法）。
  return createHash('sha256').update(value).digest('hex')
}

function temporaryDatabasePath(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-migration-'))
  temporaryDirectories.push(directory)
  return path.join(directory, 'ddnetx.sqlite3')
}

describe('SQLite 自动迁移', () => {
  it('创建契约要求的数据表和索引', () => {
    const database = new AppDatabase(':memory:')

    const tables = database
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((row) => row.name)

    expect(tables).toEqual(
      expect.arrayContaining([
        'schema_migrations',
        'watch_players',
        'player_cache',
        'presence_events',
        'player_sessions',
        'finish_events',
        'rank_snapshots',
        'notifications',
        'player_index',
        'chat_messages',
        'player_identity',
        'name_alias',
        'identity_session'
      ])
    )
    expect(
      database.get<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version DESC')?.version
    ).toBe(MIGRATIONS.at(-1)?.version)
    expect(database.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1)
    const watchPlayerColumns = database
      .all<{ name: string }>('PRAGMA table_info(watch_players)')
      .map((column) => column.name)
    expect(watchPlayerColumns).toEqual(expect.arrayContaining(['starred', 'star_group']))

    const presenceColumns = database
      .all<{ name: string }>('PRAGMA table_info(presence_events)')
      .map((column) => column.name)
    expect(presenceColumns).toEqual(expect.arrayContaining(['player_name', 'event_type']))

    const chatIndexes = database
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_messages'")
      .map((row) => row.name)
    expect(chatIndexes).toEqual(
      expect.arrayContaining(['idx_chat_at', 'idx_chat_name', 'idx_chat_channel'])
    )

    // DB v2 身份模型（阶段 C）：三张新表与它们的索引。
    const identityIndexes = database
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('player_identity', 'name_alias', 'identity_session')"
      )
      .map((row) => row.name)
    expect(identityIndexes).toEqual(
      expect.arrayContaining([
        'idx_identity_display',
        'idx_identity_merged',
        'idx_alias_lookup',
        'idx_alias_identity',
        'idx_idsession_identity',
        'idx_idsession_open'
      ])
    )

    expect(
      database.all<{ name: string }>('PRAGMA table_info(name_alias)').map((column) => column.name)
    ).toEqual(
      expect.arrayContaining([
        'identity_id',
        'name_norm',
        'name_raw',
        'clan_norm',
        'first_seen_at',
        'last_seen_at',
        'seen_count'
      ])
    )

    expect(
      database
        .all<{ name: string }>('PRAGMA table_info(identity_session)')
        .map((column) => column.name)
    ).toEqual(
      expect.arrayContaining([
        'identity_id',
        'server_key',
        'map',
        'game_type',
        'started_version',
        'ended_version'
      ])
    )

    database.close()
  })

  it('v1 -> v2 升级后新旧表都在且旧数据不丢', () => {
    const filePath = temporaryDatabasePath()

    // 手动造一个只跑到 v2 的老库（v1 全量表 + v2 app_meta），再写入旧表数据。
    const legacy = new DatabaseSync(filePath)
    legacy.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `)
    const v1 = MIGRATIONS.find((migration) => migration.version === 1)!
    const v2 = MIGRATIONS.find((migration) => migration.version === 2)!
    legacy.exec(v1.sql)
    legacy.exec(v2.sql)
    legacy
      .prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
      .run(1, v1.name, sha256(v1.sql), '2026-01-01T00:00:00.000Z')
    legacy
      .prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
      .run(2, v2.name, sha256(v2.sql), '2026-01-01T00:00:00.000Z')
    legacy
      .prepare(
        `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
         VALUES ('Legacy', 'OLD', '', '老数据', 1, 'manual', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
      )
      .run()
    legacy
      .prepare(
        `INSERT INTO app_meta(key, value, updated_at)
         VALUES ('legacy-key', 'legacy-value', '2026-01-01T00:00:00.000Z')`
      )
      .run()
    legacy.close()

    // 用当前迁移链打开同一个文件：老库应补齐到最新版本。
    const database = new AppDatabase(filePath)
    expect(
      database.get<{ version: number }>('SELECT MAX(version) AS version FROM schema_migrations')?.version
    ).toBe(MIGRATIONS.at(-1)?.version)

    // 旧表与旧数据都还在。
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count).toBe(1)
    expect(
      database.get<{ name: string; clan: string }>('SELECT name, clan FROM watch_players')?.name
    ).toBe('Legacy')
    expect(
      database.get<{ value: string }>("SELECT value FROM app_meta WHERE key = 'legacy-key'")?.value
    ).toBe('legacy-value')

    // 新表可用且为空。
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM chat_messages')?.count).toBe(0)
    database.run(
      `INSERT INTO chat_messages(at, at_iso, channel, name, text, server_key, created_at)
       VALUES ('2026/12/01 10:00:00', '2026-12-01T02:00:00.000Z', 'all', 'Alice', 'hi', '', '2026-12-01T02:00:00.000Z')`
    )
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM chat_messages')?.count).toBe(1)

    database.close()

    // 二次打开不会重复应用迁移（checksum 校验通过）。
    const reopened = new AppDatabase(filePath)
    expect(reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM chat_messages')?.count).toBe(1)
    expect(reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count).toBe(1)
    reopened.close()
  })

  it('v5 -> v6 只加表不改旧表，旧数据完整且回填可幂等重入', () => {
    const filePath = temporaryDatabasePath()

    // 造一个停在 v5 的库（阶段 C 之前的全部迁移）。
    const legacy = new DatabaseSync(filePath)
    legacy.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `)
    for (const migration of MIGRATIONS.filter((item) => item.version <= 5)) {
      legacy.exec(migration.sql)
      legacy
        .prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
        .run(migration.version, migration.name, sha256(migration.sql), '2026-01-01T00:00:00.000Z')
    }
    legacy
      .prepare(
        `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
         VALUES ('青沐', 'D', '老分类', '老备注', 1, 'manual', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`
      )
      .run()
    legacy
      .prepare(
        `INSERT INTO finish_events(player_id, player_name, map, finish_time, timestamp, server, event_key, created_at)
         VALUES (1, '青沐', 'Kinta', 61.5, 1767225600.0, 'DDNet CHN', 'legacy-finish-1', '2026-01-01T00:00:00.000Z')`
      )
      .run()
    legacy
      .prepare(
        `INSERT INTO player_sessions(player_id, server_address, server_name, map, game_type, started_at, ended_at, last_seen_at)
         VALUES (1, '1.2.3.4:8303', 'DDNet CHN', 'Kinta', 'DDNet', '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', '2026-01-01T01:00:00.000Z')`
      )
      .run()
    legacy.close()

    // 生产入口 openAppDatabase = 迁移 + identity 回填（组合根负责接线）。
    // 这里验证的正是「打开旧库即完成迁移与回填」这条端到端契约。
    const database = openAppDatabase(filePath)
    expect(
      database.get<{ version: number }>('SELECT MAX(version) AS version FROM schema_migrations')?.version
    ).toBe(MIGRATIONS.at(-1)?.version)

    // 旧表一行不少、一列不改。
    const player = database.get<{ name: string; clan: string; category: string; note: string }>(
      'SELECT name, clan, category, note FROM watch_players'
    )
    expect(player?.name).toBe('青沐')
    expect(player?.clan).toBe('D')
    expect(player?.category).toBe('老分类')
    expect(player?.note).toBe('老备注')
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_sessions')?.count).toBe(1)
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM finish_events')?.count).toBe(1)

    // 新表建好并完成回填。
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count).toBe(1)
    expect(
      database.get<{ identity_id: string; name_norm: string }>(
        'SELECT identity_id, name_norm FROM name_alias'
      )?.identity_id
    ).toBe('legacy-watch-1')

    // 回填标记落在 app_meta 里。
    expect(
      database.get<{ value: string }>(
        "SELECT value FROM app_meta WHERE key = 'identity.backfill.watch_players'"
      )?.value
    ).toBe('1')
    database.close()

    // 再开两次：不重复回填，旧数据不变。
    const reopened = openAppDatabase(filePath)
    expect(
      reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    expect(
      reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count
    ).toBe(1)
    expect(reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count).toBe(1)
    reopened.close()

    const third = openAppDatabase(filePath)
    expect(
      third.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    third.close()
  })

  it('v6 之后新库没有旧数据时也写下回填标记，避免每次启动重扫', () => {
    const filePath = temporaryDatabasePath()
    const first = openAppDatabase(filePath)
    expect(
      first.get<{ value: string }>(
        "SELECT value FROM app_meta WHERE key = 'identity.backfill.watch_players'"
      )?.value
    ).toBe('empty')
    first.close()

    const second = openAppDatabase(filePath)
    expect(
      second.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(0)
    second.close()
  })

  it('可选迁移（v7 聊天去重）失败不阻断启动，且不写入 schema_migrations 以便下次重试', () => {
    const filePath = temporaryDatabasePath()

    // 造一个 v1-v6 都已完成、但 chat_messages 表被删掉的库：
    // v7 的 DELETE/建索引必然失败，这正是 optional 迁移要覆盖的场景。
    const legacy = new DatabaseSync(filePath)
    legacy.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, ' +
        'checksum TEXT NOT NULL, applied_at TEXT NOT NULL)'
    )
    for (const migration of MIGRATIONS.filter((item) => item.version <= 6)) {
      legacy.exec(migration.sql)
      legacy
        .prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
        .run(migration.version, migration.name, sha256(migration.sql), '2026-01-01T00:00:00.000Z')
    }
    legacy.exec('DROP TABLE chat_messages')
    legacy.close()

    // 打开不得抛错（结构类迁移失败才会抛，数据修补类只记日志）。
    let database: AppDatabase | null = null
    expect(() => {
      database = new AppDatabase(filePath)
    }).not.toThrow()

    const opened = database as unknown as AppDatabase
    // v7 没被记录 → 下次启动会重试。
    expect(
      opened.get<{ version: number }>('SELECT version FROM schema_migrations WHERE version = 7')
    ).toBeUndefined()
    // 其余表仍然可用，应用能正常启动。
    expect(opened.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count).toBe(0)
    opened.close()
  })

  it('事务失败时回滚', () => {
    const database = new AppDatabase(':memory:')

    expect(() =>
      database.transaction(() => {
        database.run(
          `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
           VALUES ('Alice', '', '', '', 1, 'manual', 'now', 'now')`
        )
        throw new Error('rollback')
      })
    ).toThrow('rollback')

    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count).toBe(0)
    database.close()
  })
})
