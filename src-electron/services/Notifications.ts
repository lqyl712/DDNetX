import type { NotificationRecord, NotificationType } from '@shared/contracts'
import { parseJsonObject } from '../utils/parse'
import type { AppDatabase } from './Database'
import type { SettingsService } from './Settings'

export interface NotificationInput {
  type: NotificationType
  eventKey: string
  title: string
  body: string
  payload?: Record<string, unknown>
  createdAt?: string
}

type NotificationPresenter = (notification: NotificationRecord) => void

export class NotificationService {
  private presenter: NotificationPresenter | null = null

  constructor(
    private readonly database: AppDatabase,
    private readonly settings: SettingsService
  ) {}

  setPresenter(presenter: NotificationPresenter | null): void {
    this.presenter = presenter
  }

  create(input: NotificationInput): NotificationRecord | null {
    if (!this.isEnabled(input.type)) {
      return null
    }

    const createdAt = input.createdAt ?? new Date().toISOString()
    const payload = JSON.stringify(input.payload ?? {})
    const result = this.database.db
      .prepare(
        `INSERT OR IGNORE INTO notifications(
           type, event_key, title, body, payload, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(input.type, input.eventKey, input.title, input.body, payload, createdAt)

    if (Number(result.changes) === 0) {
      return null
    }

    const notification: NotificationRecord = {
      id: Number(result.lastInsertRowid),
      type: input.type,
      eventKey: input.eventKey,
      title: input.title,
      body: input.body,
      payload: input.payload ?? {},
      createdAt,
      readAt: null
    }

    if (!isQuietHours(this.settings.get())) {
      this.presenter?.(notification)
    }
    return notification
  }

  list(limit = 100): NotificationRecord[] {
    return this.database
      .all<Record<string, unknown>>(
        'SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?',
        clampLimit(limit)
      )
      .map(mapNotification)
  }

  markAllRead(): void {
    this.database.run('UPDATE notifications SET read_at = ? WHERE read_at IS NULL', new Date().toISOString())
  }

  /**
   * 删除早于 `now - retentionDays` 的通知，返回删除行数。
   *
   * 为什么必须有：notifications 由 PresenceService 每次上下线/换服时写入，
   * 是**只增不减**的表——本轮审计发现全仓没有任何 DELETE 语句，
   * 长期运行会一直涨。清理挂在 AppContext 既有的保留期定时器上，
   * 与历史事件共用同一个天数（都是「给用户回看的记录」）。
   *
   * 未读通知也照删：90 天前没人看过的通知，再留也不会被看到。
   */
  purgeExpired(retentionDays: number, now: Date = new Date()): number {
    const days = Number.isFinite(retentionDays) && retentionDays > 0 ? Math.trunc(retentionDays) : 90
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60_000).toISOString()
    const result = this.database.db
      .prepare('DELETE FROM notifications WHERE created_at < ?')
      .run(cutoff)
    return Number(result.changes)
  }

  private isEnabled(type: NotificationType): boolean {
    const settings = this.settings.get().notifications
    if (!settings.enabled) {
      return false
    }

    switch (type) {
      case 'presence-online':
        return settings.online
      case 'presence-offline':
        return settings.offline
      case 'server-change':
        return settings.serverChange
      case 'rank-milestone':
      case 'points-milestone':
        return settings.milestones
      case 'finish':
        return settings.finishes
    }
  }
}

export function isQuietHours(
  settings: ReturnType<SettingsService['get']>,
  now = new Date()
): boolean {
  const quiet = settings.notifications
  if (!quiet.quietHoursEnabled || !quiet.quietHoursStart || !quiet.quietHoursEnd) {
    return false
  }

  const current = minutesOfDay(now)
  const start = parseClock(quiet.quietHoursStart)
  const end = parseClock(quiet.quietHoursEnd)
  if (start === null || end === null) {
    return false
  }

  if (start === end) {
    return true
  }
  if (start < end) {
    return current >= start && current < end
  }
  return current >= start || current < end
}

function mapNotification(row: Record<string, unknown>): NotificationRecord {
  return {
    id: Number(row.id),
    type: String(row.type) as NotificationType,
    eventKey: String(row.event_key),
    title: String(row.title),
    body: String(row.body),
    payload: parseJsonObject(row.payload),
    createdAt: String(row.created_at),
    readAt: row.read_at ? String(row.read_at) : null
  }
}

function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes()
}

function parseClock(value: string): number | null {
  const match = value.match(/^(\d{2}):(\d{2})$/)
  if (!match) {
    return null
  }
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour < 24 && minute < 60 ? hour * 60 + minute : null
}

function clampLimit(value: number): number {
  return Math.max(1, Math.min(500, Math.trunc(value)))
}
