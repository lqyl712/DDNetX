import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { Logger } from '../utils/logger'

export interface Migration {
  version: number
  name: string
  sql: string
  /**
   * 允许失败：失败时只记日志、不记录到 schema_migrations、**不阻断启动**，
   * 下次启动会重试（因此 SQL 必须可重入）。
   *
   * 只用于「数据修补类」迁移（例如去重后建唯一索引）：这类迁移失败
   * 不应该让整个应用打不开，而结构类迁移失败必须立刻暴露。
   */
  optional?: boolean
}

const logger = new Logger('AppDatabase')

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS watch_players (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        clan TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('config', 'manual')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_players_name_clan
        ON watch_players(name COLLATE NOCASE, clan COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_watch_players_enabled ON watch_players(enabled);

      CREATE TABLE IF NOT EXISTS player_cache (
        cache_key TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        etag TEXT,
        source TEXT NOT NULL,
        body TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_player_cache_expires ON player_cache(expires_at);

      CREATE TABLE IF NOT EXISTS presence_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER,
        event_type TEXT NOT NULL,
        state TEXT NOT NULL,
        server_address TEXT NOT NULL DEFAULT '',
        server_name TEXT NOT NULL DEFAULT '',
        map TEXT NOT NULL DEFAULT '',
        game_type TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (player_id) REFERENCES watch_players(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_presence_events_player_time
        ON presence_events(player_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_presence_events_time ON presence_events(created_at DESC);

      CREATE TABLE IF NOT EXISTS player_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER NOT NULL,
        server_address TEXT NOT NULL,
        server_name TEXT NOT NULL DEFAULT '',
        map TEXT NOT NULL DEFAULT '',
        game_type TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL,
        ended_at TEXT,
        last_seen_at TEXT NOT NULL,
        FOREIGN KEY (player_id) REFERENCES watch_players(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_player_sessions_player_time
        ON player_sessions(player_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_player_sessions_ended ON player_sessions(ended_at);

      CREATE TABLE IF NOT EXISTS finish_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER,
        player_name TEXT NOT NULL,
        map TEXT NOT NULL,
        finish_time REAL NOT NULL,
        timestamp REAL NOT NULL,
        server TEXT NOT NULL DEFAULT '',
        event_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        FOREIGN KEY (player_id) REFERENCES watch_players(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_finish_events_player_time
        ON finish_events(player_name COLLATE NOCASE, timestamp DESC);

      CREATE TABLE IF NOT EXISTS rank_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER,
        player_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        rank INTEGER,
        points INTEGER NOT NULL DEFAULT 0,
        captured_at TEXT NOT NULL,
        FOREIGN KEY (player_id) REFERENCES watch_players(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rank_snapshots_player_kind
        ON rank_snapshots(player_name COLLATE NOCASE, kind, captured_at DESC);

      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        event_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        read_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at);

      CREATE TABLE IF NOT EXISTS player_index (
        name_key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        rank INTEGER,
        team_points INTEGER NOT NULL DEFAULT 0,
        team_rank INTEGER,
        personal_points INTEGER NOT NULL DEFAULT 0,
        personal_rank INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_player_index_name ON player_index(name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_player_index_points ON player_index(points DESC);

      CREATE TABLE IF NOT EXISTS player_index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS player_index_staging (
        name_key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        rank INTEGER,
        team_points INTEGER NOT NULL DEFAULT 0,
        team_rank INTEGER,
        personal_points INTEGER NOT NULL DEFAULT 0,
        personal_rank INTEGER,
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    version: 2,
    name: 'app_metadata',
    sql: `
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    version: 3,
    name: 'watch_player_stars',
    sql: `
      ALTER TABLE watch_players
        ADD COLUMN starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1));
      ALTER TABLE watch_players
        ADD COLUMN star_group TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_watch_players_order
        ON watch_players(starred DESC, star_group COLLATE NOCASE, name COLLATE NOCASE);
    `
  },
  {
    version: 4,
    name: 'presence_event_player_name',
    sql: `
      ALTER TABLE presence_events
        ADD COLUMN player_name TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_presence_events_player_name
        ON presence_events(player_name COLLATE NOCASE, created_at DESC);
    `
  },
  {
    // 任务 2.2：聊天落库表。纯新增表 + 索引，不改任何既有表，因此对老库是**非破坏性**的。
    // 之所以叫 chat_messages 而不是复用 presence_events：聊天量大、字段不同，
    // 且保留期（默认 7 天）与历史事件保留期（默认 90 天）是两套独立策略。
    version: 5,
    name: 'chat_messages',
    sql: `
      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        at_iso TEXT NOT NULL,
        channel TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        server_key TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_at ON chat_messages(at_iso DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_name
        ON chat_messages(name COLLATE NOCASE, at_iso DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_channel ON chat_messages(channel, at_iso DESC);
    `
  },
  {
    // M1 阶段 C：DB v2 身份模型。**只加表，不改旧表**，回滚安全。
    //
    // 背景：旧模型用名字字符串当主键，改名即历史断裂（E3）。
    // v2 用 player_identity.id 作不变主键，名字降级为 name_alias 里的可变属性。
    // 表名用 identity_session 而不是 session：避开 SQL 保留字，语义也更清楚。
    version: 6,
    name: 'identity_v2',
    sql: `
      CREATE TABLE IF NOT EXISTS player_identity (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        merged_into TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_identity_display ON player_identity(display_name COLLATE NOCASE);
      CREATE INDEX IF NOT EXISTS idx_identity_merged ON player_identity(merged_into);

      CREATE TABLE IF NOT EXISTS name_alias (
        identity_id TEXT NOT NULL REFERENCES player_identity(id) ON DELETE CASCADE,
        name_norm TEXT NOT NULL,
        name_raw TEXT NOT NULL,
        clan_norm TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (identity_id, name_norm, clan_norm)
      );
      CREATE INDEX IF NOT EXISTS idx_alias_lookup ON name_alias(name_norm, clan_norm);
      CREATE INDEX IF NOT EXISTS idx_alias_identity ON name_alias(identity_id);

      CREATE TABLE IF NOT EXISTS identity_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_id TEXT NOT NULL REFERENCES player_identity(id) ON DELETE CASCADE,
        server_key TEXT NOT NULL,
        server_name TEXT NOT NULL DEFAULT '',
        map TEXT NOT NULL DEFAULT '',
        game_type TEXT NOT NULL DEFAULT '',
        started_version INTEGER NOT NULL,
        ended_version INTEGER,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_idsession_identity ON identity_session(identity_id, started_version DESC);
      CREATE INDEX IF NOT EXISTS idx_idsession_open ON identity_session(ended_version);
    `
  },
  {
    // 聊天去重：chat_messages 原本没有唯一键，同一行日志被 tail 重放一次
    // （文件轮转、进程重启、手动粘贴）就会产生一条重复消息。
    //
    // 两条语句必须分开执行且都可重入：
    //   1. DELETE 历史重复行：按 (at_iso, channel, name, text) 分组，保留最小 id；
    //      没有重复时是空操作。
    //   2. CREATE UNIQUE INDEX IF NOT EXISTS：已经存在则跳过。
    // 之后写入改 INSERT OR IGNORE（见 ChatLog.append），重复行不再入库。
    //
    // optional=true：去重失败（例如老库里存在 NULL 文本的脏行）不能阻断启动，
    // 只记日志并在下次启动重试；索引没建成时 INSERT OR IGNORE 退化为普通插入，
    // 行为等价于迁移前，不会丢数据。
    version: 7,
    name: 'chat_messages_dedupe',
    optional: true,
    sql: `
      DELETE FROM chat_messages
       WHERE id NOT IN (
         SELECT MIN(id) FROM chat_messages
          GROUP BY at_iso, channel, name, text
       );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_dedupe
        ON chat_messages(at_iso, channel, name, text);
    `
  }
]

/**
 * 打开数据库时的选项。
 *
 * onReady 是**注入**而不是在 Database 里直接调用领域代码：
 * 基础设施层反向依赖领域层（identity/backfill）会让「建结构」与「搬业务数据」
 * 耦合，也会让只验证迁移链的单元测试无法单独运行。组合根
 * （services/DatabaseBootstrap.ts）负责把两者接起来。
 */
export interface AppDatabaseOptions {
  /** 迁移完成后立即执行一次（失败只记日志，不阻断启动）。 */
  onReady?: (database: AppDatabase) => void
}

export class AppDatabase {
  readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private transactionDepth = 0
  private savepointSeq = 0

  constructor(readonly filePath: string, options: AppDatabaseOptions = {}) {
    if (filePath !== ':memory:') {
      mkdirSync(path.dirname(filePath), { recursive: true })
    }

    this.db = new DatabaseSync(filePath, {
      enableForeignKeyConstraints: true,
      timeout: 5_000
    })
    this.configure()
    this.migrate()
    this.runReadyHook(options.onReady)
  }

  /**
   * 执行就绪回调（领域级初始化，例如 v1→v2 身份回填）。
   *
   * 失败不抛：回填失败不该让应用打不开——旧数据仍在 watch_players 里，
   * resolver 会按需新建 identity，下次启动回填会重试（标记未写入即重入）。
   */
  private runReadyHook(hook?: (database: AppDatabase) => void): void {
    if (!hook) {
      return
    }
    try {
      hook(this)
    } catch (error) {
      logger.warn('数据库就绪回调失败，已跳过', error)
    }
  }

  private configure(): void {
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA synchronous = NORMAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
  }

  migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `)

    const appliedRows = this.db.prepare('SELECT version, checksum FROM schema_migrations').all()
    const applied = new Map(
      appliedRows.map((row) => [Number(row.version), String(row.checksum)])
    )

    for (const migration of MIGRATIONS) {
      const checksum = sha256Sync(migration.sql)
      const previousChecksum = applied.get(migration.version)

      if (previousChecksum) {
        if (previousChecksum !== checksum) {
          throw new Error(`迁移校验失败：schema_migrations v${migration.version}`)
        }
        continue
      }

      try {
        this.transaction(() => {
          this.db.exec(migration.sql)
          this.db
            .prepare(
              `INSERT INTO schema_migrations(version, name, checksum, applied_at)
               VALUES (?, ?, ?, ?)`
            )
            .run(migration.version, migration.name, checksum, new Date().toISOString())
        })
      } catch (error) {
        if (!migration.optional) {
          throw error
        }
        // 可选迁移失败：不写 schema_migrations（下次启动重试），也不阻断启动。
        logger.warn(`可选迁移 v${migration.version}（${migration.name}）失败，已跳过`, error)
      }
    }

    // 注意：v2 的 identity 回填**不在这里**（W2）。
    // 基础设施层（Database）反向依赖领域层（identity/backfill）会让
    // 「迁移」与「业务数据搬运」耦合在一起，也让单元测试无法单独验证迁移链。
    // 回填通过构造参数 onReady 注入（见 AppDatabaseOptions）：
    //   - 生产：组合根 services/DatabaseBootstrap.ts 传入 backfillIdentities；
    //   - 测试：可以直接 new AppDatabase(path) 验证纯迁移链。
    // backfillIdentities 自带 app_meta 幂等标记，重复调用是空操作。
  }

  private statement(sql: string): StatementSync {
    let cached = this.statements.get(sql)
    if (!cached) {
      cached = this.db.prepare(sql)
      this.statements.set(sql, cached)
    }
    return cached
  }

  run(sql: string, ...values: SQLInputValue[]): void {
    this.statement(sql).run(...values)
  }

  get<T extends Record<string, unknown>>(sql: string, ...values: SQLInputValue[]): T | undefined {
    return this.statement(sql).get(...values) as T | undefined
  }

  all<T extends Record<string, unknown>>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.statement(sql).all(...values) as T[]
  }

  /**
   * 事务：外层用 BEGIN IMMEDIATE，嵌套层用 SAVEPOINT。
   *
   * 为什么必须支持嵌套：ChatLog.append / History.clear / backfillIdentities 等
   * 各自都开了 transaction，一旦被另一个 transaction 包住（迁移、批量导入、
   * 未来的「一次刷新写多张表」），旧的实现会直接执行 `BEGIN IMMEDIATE` 并抛
   * "cannot start a transaction within a transaction"——整条写入路径炸掉。
   *
   * 语义与 SQLite 一致：
   *   - 最外层成功 → COMMIT，失败 → ROLLBACK；
   *   - 内层成功 → RELEASE SAVEPOINT，失败 → ROLLBACK TO SAVEPOINT 后继续向外抛，
   *     外层可以选择吞掉异常继续（savepoint 已经回滚到进入前的状态）。
   */
  transaction<T>(work: () => T): T {
    if (this.transactionDepth > 0) {
      return this.nestedTransaction(work)
    }

    this.db.exec('BEGIN IMMEDIATE')
    this.transactionDepth += 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch (rollbackError) {
        // 事务可能已被 SQLite 自动回滚（例如遇到致命 IO 错误）：
        // 此时 ROLLBACK 会抛「no transaction is active」，不应盖掉原始错误。
        logger.warn('事务回滚失败（原始错误优先）', rollbackError)
      }
      throw error
    } finally {
      this.transactionDepth -= 1
    }
  }

  /** 当前嵌套深度：0 表示没有活动事务（诊断/测试用）。 */
  get transactionLevel(): number {
    return this.transactionDepth
  }

  private nestedTransaction<T>(work: () => T): T {
    const name = `ddnetx_sp_${this.savepointSeq}`
    this.savepointSeq += 1
    this.db.exec(`SAVEPOINT ${name}`)
    this.transactionDepth += 1
    try {
      const result = work()
      this.db.exec(`RELEASE ${name}`)
      return result
    } catch (error) {
      try {
        this.db.exec(`ROLLBACK TO ${name}`)
        this.db.exec(`RELEASE ${name}`)
      } catch (rollbackError) {
        logger.warn('savepoint 回滚失败（原始错误优先）', rollbackError)
      }
      throw error
    } finally {
      this.transactionDepth -= 1
    }
  }

  close(): void {
    this.statements.clear()
    this.db.close()
  }
}

function sha256Sync(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function isSqliteConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint|unique/i.test(error.message)
}

