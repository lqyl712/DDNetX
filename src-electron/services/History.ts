import type { HistoryEvent, HistoryQuery, HistoryQueryResult, NotificationRecord } from '@shared/contracts'
import { parseJsonObject } from '../utils/parse'
import type { AppDatabase } from './Database'
import type { SettingsService } from './Settings'

export interface HistoryEventInput {
  playerId?: number | null
  playerName: string
  type: HistoryEvent['type']
  serverAddress?: string
  serverName?: string
  map?: string
  payload?: Record<string, unknown>
  createdAt?: string
}

interface HistoryRow extends Record<string, unknown> {
  id: number
  player_name: string
  event_type: HistoryEvent['type']
  server_address: string
  server_name: string
  map: string
  game_type: string
  payload: string
  created_at: string
}

export class HistoryService {
  constructor(
    private readonly database: AppDatabase,
    private readonly settings: SettingsService
  ) {}

  record(input: HistoryEventInput): HistoryEvent {
    const createdAt = input.createdAt ?? new Date().toISOString()
    const payload = JSON.stringify(input.payload ?? {})
    const result = this.database.db
      .prepare(
        `INSERT INTO presence_events(
           player_id, player_name, event_type, state, server_address, server_name,
           map, game_type, payload, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.playerId ?? null,
        input.playerName,
        input.type,
        input.type === 'online' ? 'online' : input.type === 'offline' ? 'offline' : 'unknown',
        input.serverAddress ?? '',
        input.serverName ?? '',
        input.map ?? '',
        '',
        payload,
        createdAt
      )

    if (input.type === 'finish') {
      const eventKey = String(
        input.payload?.eventKey ??
          `${input.playerName}:${input.map ?? ''}:${input.payload?.timestamp ?? createdAt}`
      )
      this.database.db
        .prepare(
          `INSERT OR IGNORE INTO finish_events(
             player_id, player_name, map, finish_time, timestamp, server, event_key, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.playerId ?? null,
          input.playerName,
          input.map ?? '',
          Number(input.payload?.time ?? 0),
          Number(input.payload?.timestamp ?? 0),
          input.serverName ?? input.serverAddress ?? '',
          eventKey,
          createdAt
        )
    }

    return {
      id: Number(result.lastInsertRowid),
      playerName: input.playerName,
      type: input.type,
      serverAddress: input.serverAddress ?? '',
      serverName: input.serverName ?? '',
      map: input.map ?? '',
      payload: input.payload ?? {},
      createdAt
    }
  }

  query(query: HistoryQuery = {}): HistoryQueryResult {
    const where: string[] = []
    const values: Array<string | number> = []

    if (query.playerName) {
      where.push('player_name = ? COLLATE NOCASE')
      values.push(query.playerName)
    }
    if (query.type) {
      where.push('event_type = ?')
      values.push(query.type)
    }
    if (query.from) {
      where.push('created_at >= ?')
      values.push(query.from)
    }
    if (query.to) {
      where.push('created_at <= ?')
      values.push(query.to)
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number(
      this.database.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM (
           SELECT id, player_name, event_type, created_at FROM presence_events ${whereSql}
         )`,
        ...values
      )?.count ?? 0
    )
    const limit = query.limit ?? 100
    const offset = query.offset ?? 0
    const rows = this.database.all<HistoryRow>(
      `SELECT
         id,
         player_name,
         event_type,
         server_address,
         server_name,
         map,
         game_type,
         payload,
         created_at
       FROM presence_events
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      ...values,
      limit,
      offset
    )

    return {
      events: rows.map(mapHistoryRow),
      total
    }
  }

  clear(): void {
    this.database.transaction(() => {
      this.database.run('DELETE FROM presence_events')
      this.database.run('DELETE FROM finish_events')
      this.database.run('DELETE FROM rank_snapshots')
      this.database.run('DELETE FROM player_sessions')
    })
  }

  export(format: 'json' | 'csv'): string {
    const events = this.query({ limit: 10_000 }).events
    if (format === 'json') {
      return `${JSON.stringify(events, null, 2)}\n`
    }

    const header = ['id', 'playerName', 'type', 'serverAddress', 'serverName', 'map', 'payload', 'createdAt']
    const rows = events.map((event) => [
      event.id,
      event.playerName,
      event.type,
      event.serverAddress,
      event.serverName,
      event.map,
      JSON.stringify(event.payload),
      event.createdAt
    ])
    return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n')
  }

  purgeExpired(retentionDays = this.settings.get().historyRetentionDays): number {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60_000).toISOString()
    const result = this.database.db
      .prepare('DELETE FROM presence_events WHERE created_at < ?')
      .run(cutoff)
    this.database.run('DELETE FROM finish_events WHERE created_at < ?', cutoff)
    this.database.run('DELETE FROM rank_snapshots WHERE captured_at < ?', cutoff)
    this.database.run('DELETE FROM player_sessions WHERE COALESCE(ended_at, last_seen_at) < ?', cutoff)
    return Number(result.changes)
  }

  notifications(limit = 100): NotificationRecord[] {
    return this.database
      .all<Record<string, unknown>>(
        `SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?`,
        limit
      )
      .map((row) => ({
        id: Number(row.id),
        type: String(row.type) as NotificationRecord['type'],
        eventKey: String(row.event_key),
        title: String(row.title),
        body: String(row.body),
        payload: parseJsonObject(row.payload),
        createdAt: String(row.created_at),
        readAt: row.read_at ? String(row.read_at) : null
      }))
  }
}

function mapHistoryRow(row: HistoryRow): HistoryEvent {
  return {
    id: Number(row.id),
    playerName: String(row.player_name),
    type: row.event_type,
    serverAddress: String(row.server_address),
    serverName: String(row.server_name),
    map: String(row.map),
    payload: parseJsonObject(row.payload),
    createdAt: String(row.created_at)
  }
}

function csvCell(value: unknown): string {
  const text = String(value ?? '')
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
