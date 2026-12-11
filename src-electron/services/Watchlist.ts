import type { WatchPlayer, WatchPlayerInput } from '@shared/contracts'
import { AppException } from '../utils/result'
import type { ConfigService } from './Config'
import type { AppDatabase } from './Database'
import { isSqliteConstraintError } from './Database'
import type { SettingsService } from './Settings'

interface WatchPlayerRow extends Record<string, unknown> {
  id: number
  name: string
  clan: string
  category: string
  note: string
  enabled: number
  starred: number
  star_group: string
  source: 'config' | 'manual'
  created_at: string
  updated_at: string
}

export class WatchlistService {
  constructor(
    private readonly database: AppDatabase,
    private readonly settings: SettingsService,
    private readonly config: ConfigService
  ) {}

  async list(): Promise<WatchPlayer[]> {
    if (this.settings.get().watchlistMode === 'config') {
      await this.syncFromConfig()
    }
    return this.listRows()
  }

  async add(input: WatchPlayerInput): Promise<WatchPlayer> {
    const name = input.name.trim()
    const clan = (input.clan ?? '').trim()
    const existing = this.findByNameClan(name, clan)

    if (existing) {
      throw new AppException('WATCHLIST_DUPLICATE', '该玩家已在关注列表中')
    }

    if (this.settings.get().watchlistMode === 'config') {
      await this.config.upsertFriend(name, clan)
    }

    const now = new Date().toISOString()
    try {
      const result = this.database.db
        .prepare(
          `INSERT INTO watch_players(
             name, clan, category, note, enabled, starred, star_group, source, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          name,
          clan,
          input.category?.trim() ?? '',
          input.note?.trim() ?? '',
          input.enabled === false ? 0 : 1,
          input.starred ? 1 : 0,
          input.starGroup?.trim() ?? '',
          this.settings.get().watchlistMode === 'config' ? 'config' : 'manual',
          now,
          now
        )

      return this.get(Number(result.lastInsertRowid))
    } catch (error) {
      if (isSqliteConstraintError(error)) {
        throw new AppException('WATCHLIST_DUPLICATE', '该玩家已在关注列表中')
      }
      throw error
    }
  }

  async update(id: number, patch: Partial<WatchPlayerInput>): Promise<WatchPlayer> {
    const current = this.get(id)
    const nextName = patch.name?.trim() ?? current.name
    const nextClan = patch.clan === undefined ? current.clan : patch.clan.trim()

    if (this.settings.get().watchlistMode === 'config') {
      if (nextName !== current.name || nextClan !== current.clan) {
        await this.config.replaceFriend(
          { name: current.name, clan: current.clan },
          { name: nextName, clan: nextClan }
        )
      }
    }

    const now = new Date().toISOString()
    this.database.db
      .prepare(
        `UPDATE watch_players
         SET name = ?, clan = ?, category = ?, note = ?, enabled = ?, starred = ?, star_group = ?, source = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextName,
        nextClan,
        patch.category?.trim() ?? current.category,
        patch.note?.trim() ?? current.note,
        patch.enabled === undefined ? (current.enabled ? 1 : 0) : patch.enabled ? 1 : 0,
        patch.starred === undefined ? (current.starred ? 1 : 0) : patch.starred ? 1 : 0,
        patch.starGroup === undefined ? current.starGroup : patch.starGroup.trim(),
        this.settings.get().watchlistMode === 'config' ? 'config' : current.source,
        now,
        id
      )

    return this.get(id)
  }

  async remove(id: number): Promise<void> {
    const current = this.get(id)
    if (this.settings.get().watchlistMode === 'config') {
      await this.config.removeFriend(current.name, current.clan)
    }
    this.database.run('DELETE FROM watch_players WHERE id = ?', id)
  }

  async importFromConfig(): Promise<WatchPlayer[]> {
    await this.syncFromConfig()
    return this.listRows()
  }

  async snapshotConfig(): Promise<WatchPlayer[]> {
    const snapshot = await this.config.read(true)
    const now = new Date().toISOString()
    return snapshot.friends.map((friend, index) => ({
      id: index + 1,
      name: friend.name,
      clan: friend.clan,
      category: '',
      note: '',
      enabled: true,
      starred: false,
      starGroup: '',
      source: 'config',
      createdAt: now,
      updatedAt: now
    }))
  }

  findByNameClan(name: string, clan = ''): WatchPlayer | null {
    const row = this.database.get<WatchPlayerRow>(
      'SELECT * FROM watch_players WHERE name = ? COLLATE NOCASE AND clan = ? COLLATE NOCASE LIMIT 1',
      name,
      clan
    )
    return row ? mapRow(row) : null
  }

  private get(id: number): WatchPlayer {
    const row = this.database.get<WatchPlayerRow>('SELECT * FROM watch_players WHERE id = ?', id)
    if (!row) {
      throw new AppException('WATCHLIST_NOT_FOUND', '关注玩家不存在')
    }
    return mapRow(row)
  }

  private listRows(): WatchPlayer[] {
    return this.database
      .all<WatchPlayerRow>(
        `SELECT * FROM watch_players
         ORDER BY starred DESC, star_group COLLATE NOCASE, name COLLATE NOCASE`
      )
      .map(mapRow)
  }

  private async syncFromConfig(): Promise<void> {
    const snapshot = await this.config.read(true)
    const now = new Date().toISOString()
    const configKeys = new Set(snapshot.friends.map(friendKey))

    this.database.transaction(() => {
      const statement = this.database.db.prepare(
        `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
         VALUES (?, ?, '', '', 1, 'config', ?, ?)
         ON CONFLICT(name COLLATE NOCASE, clan COLLATE NOCASE) DO UPDATE SET
           name = excluded.name,
           clan = excluded.clan,
           enabled = 1,
           source = 'config',
           updated_at = excluded.updated_at`
      )

      for (const friend of snapshot.friends) {
        statement.run(friend.name, friend.clan, now, now)
      }

      const configuredRows = this.database.all<{ id: number; name: string; clan: string }>(
        "SELECT id, name, clan FROM watch_players WHERE source = 'config'"
      )
      for (const row of configuredRows) {
        if (!configKeys.has(friendKey({ name: row.name, clan: row.clan }))) {
          this.database.run('DELETE FROM watch_players WHERE id = ?', row.id)
        }
      }
    })
  }
}

function friendKey(friend: { name: string; clan: string }): string {
  return `${friend.name.toLocaleLowerCase()}\0${friend.clan.toLocaleLowerCase()}`
}

function mapRow(row: WatchPlayerRow): WatchPlayer {
  return {
    id: Number(row.id),
    name: String(row.name),
    clan: String(row.clan),
    category: String(row.category),
    note: String(row.note),
    enabled: Boolean(row.enabled),
    starred: Boolean(row.starred),
    starGroup: String(row.star_group),
    source: row.source,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}
