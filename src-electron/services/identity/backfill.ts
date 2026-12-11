import type { AppDatabase } from '../Database'
import { normalizeClan, normalizeName } from './normalize'

/** app_meta 里的幂等标记键。 */
export const IDENTITY_BACKFILL_META_KEY = 'identity.backfill.watch_players'

export interface IdentityBackfillResult {
  /** 是否真的执行了回填（已执行过或没有旧数据时为 false）。 */
  ran: boolean
  /** 新建的 identity 条数。 */
  identities: number
  /** 写入的 alias 条数。 */
  aliases: number
}

interface WatchPlayerRow extends Record<string, unknown> {
  id: number
  name: string
  clan: string
  created_at: string
  updated_at: string
}

interface AppMetaRow extends Record<string, unknown> {
  key: string
  value: string
}

/**
 * v1 → v2 数据回填：watch_players → player_identity + name_alias。
 *
 * 两个硬约束（IDENTITY-DESIGN.md 5.2）：
 *   1. **用 watch_players.id 关联**，绝不用 name join —— 同名玩家会被错配成一个人。
 *   2. 旧表只读不写，回滚开关一切就能回到旧行为。
 *
 * 回填是幂等的：优先查 app_meta 里的标记；没有 app_meta 表（理论上不会，
 * 但老库可能只有 v1）时退化为「player_identity 是否为空」。
 */
export function backfillIdentities(database: AppDatabase): IdentityBackfillResult {
  const empty = { ran: false, identities: 0, aliases: 0 }

  if (hasMeta(database, IDENTITY_BACKFILL_META_KEY)) {
    return empty
  }

  const players = database.all<WatchPlayerRow>(
    'SELECT id, name, clan, created_at, updated_at FROM watch_players ORDER BY id'
  )

  if (players.length === 0) {
    // 没有旧数据也要打标记：否则每次启动都会重扫一遍 watch_players。
    writeMeta(database, IDENTITY_BACKFILL_META_KEY, 'empty')
    return empty
  }

  // 第二个闸门：player_identity 已经有数据说明回填过（或用户已手动建过），不重复灌。
  const existingIdentities = Number(
    database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count ?? 0
  )
  if (existingIdentities > 0) {
    writeMeta(database, IDENTITY_BACKFILL_META_KEY, 'skipped-existing')
    return empty
  }

  let aliases = 0
  database.transaction(() => {
    for (const player of players) {
      const identityId = `legacy-watch-${player.id}`
      const nameRaw = player.name ?? ''
      const clanRaw = player.clan ?? ''
      const createdAt = player.created_at || new Date().toISOString()
      const updatedAt = player.updated_at || createdAt
      const nameNorm = normalizeName(nameRaw)
      const clanNorm = normalizeClan(clanRaw)

      database.run(
        'INSERT INTO player_identity(id, display_name, created_at, merged_into) VALUES (?, ?, ?, NULL)',
        identityId,
        nameRaw,
        createdAt
      )

      // 空名字（只有战队的 add_friend 条目，如 '"" "悠游星"'）不写 alias：
      // 空 name_norm 会让所有空名条目撞主键，反而制造误合并。
      if (!nameNorm) continue

      database.run(
        'INSERT INTO name_alias(identity_id, name_norm, name_raw, clan_norm, first_seen_at, last_seen_at, seen_count) ' +
          'VALUES (?, ?, ?, ?, ?, ?, 1)',
        identityId,
        nameNorm,
        nameRaw,
        clanNorm,
        createdAt,
        updatedAt
      )
      aliases += 1
    }
    writeMeta(database, IDENTITY_BACKFILL_META_KEY, String(players.length))
  })

  return { ran: true, identities: players.length, aliases }
}

function hasMeta(database: AppDatabase, key: string): boolean {
  if (!tableExists(database, 'app_meta')) return false
  const row = database.get<AppMetaRow>('SELECT key, value FROM app_meta WHERE key = ?', key)
  return Boolean(row)
}

function writeMeta(database: AppDatabase, key: string, value: string): void {
  if (!tableExists(database, 'app_meta')) return
  database.run(
    'INSERT INTO app_meta(key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    key,
    value,
    new Date().toISOString()
  )
}

function tableExists(database: AppDatabase, name: string): boolean {
  const row = database.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    name
  )
  return Boolean(row)
}
