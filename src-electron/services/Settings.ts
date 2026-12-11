import path from 'node:path'
import { z } from 'zod'
import type { AppSettings } from '@shared/contracts'
import { atomicWriteFile, backupFile, readTextIfExists } from '../utils/files'
import { Logger } from '../utils/logger'
import { isRecord } from '../utils/parse'
import type { AppPaths } from './Paths'

const SETTINGS_VERSION = 1

/** presenceRefreshSeconds 允许范围，与 IPC 更新路径的校验保持一致。 */
const PRESENCE_REFRESH_MIN_SECONDS = 5
const PRESENCE_REFRESH_MAX_SECONDS = 300

/** chatRetentionDays 允许范围：少于 1 天没意义，多于 90 天磁盘吃不消。 */
export const CHAT_RETENTION_MIN_DAYS = 1
export const CHAT_RETENTION_MAX_DAYS = 90
export const CHAT_RETENTION_DEFAULT_DAYS = 7

export const DEFAULT_SETTINGS: AppSettings = {
  version: SETTINGS_VERSION,
  locale: 'zh-CN',
  theme: 'dark',
  identity: {
    playerName: '',
    clan: '',
    source: 'manual'
  },
  watchlistMode: 'independent',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 3600,
  rankRefreshSeconds: 1800,
  presenceRefreshSeconds: 5,
  renameBlacklist: [{ name: 'Axiom', clan: '' }],
  minimizeToTray: true,
  startAtLogin: false,
  notifications: {
    enabled: true,
    online: true,
    offline: true,
    serverChange: true,
    milestones: true,
    finishes: true,
    quietHoursEnabled: false,
    quietHoursStart: '23:00',
    quietHoursEnd: '07:00'
  },
  fullPlayerIndexEnabled: false,
  historyRetentionDays: 90,
  chatRetentionDays: CHAT_RETENTION_DEFAULT_DAYS,
  joinPreferred: 'auto',
  autoUpdateEnabled: true,
  presenceEngine: 'legacy'
}

const appSettingsSchema = z.object({
  version: z.number().int().positive(),
  locale: z.literal('zh-CN'),
  theme: z.enum(['light', 'dark', 'system']),
  identity: z.object({
    playerName: z.string(),
    clan: z.string(),
    source: z.enum(['config', 'manual'])
  }),
  watchlistMode: z.enum(['independent', 'config']),
  dataSourceMode: z.enum(['auto', 'official', 'mirror', 'offline']),
  serverRefreshSeconds: z.number().int().positive(),
  playerRefreshSeconds: z.number().int().positive(),
  mapRefreshSeconds: z.number().int().positive(),
  rankRefreshSeconds: z.number().int().positive(),
  presenceRefreshSeconds: z
    .number()
    .int()
    .min(PRESENCE_REFRESH_MIN_SECONDS)
    .max(PRESENCE_REFRESH_MAX_SECONDS),
  renameBlacklist: z.array(z.object({ name: z.string(), clan: z.string() })),
  minimizeToTray: z.boolean(),
  startAtLogin: z.boolean(),
  notifications: z.object({
    enabled: z.boolean(),
    online: z.boolean(),
    offline: z.boolean(),
    serverChange: z.boolean(),
    milestones: z.boolean(),
    finishes: z.boolean(),
    quietHoursEnabled: z.boolean(),
    quietHoursStart: z.string(),
    quietHoursEnd: z.string()
  }),
  fullPlayerIndexEnabled: z.boolean(),
  historyRetentionDays: z.number().int().positive(),
  // 取值区间由 clampChatRetentionDays 先行夹紧，这里只做落到区间内的兜底校验。
  chatRetentionDays: z.number().int().min(CHAT_RETENTION_MIN_DAYS).max(CHAT_RETENTION_MAX_DAYS),
  joinPreferred: z.enum(['ddnet', 'steam', 'auto']),
  autoUpdateEnabled: z.boolean(),
  // 三态枚举：老 settings.json 缺该字段时由 DEFAULT_SETTINGS 兜底为 'legacy'。
  presenceEngine: z.enum(['legacy', 'shadow', 'pure'])
})

interface StoredSettings {
  schemaVersion: number
  configPath: string | null
  settings: AppSettings
}

type SettingsFileWriter = (filePath: string, content: string | Buffer) => Promise<void>

export function normalizeSettings(value: unknown): AppSettings {
  const source = isRecord(value) ? value : {}
  const notifications = isRecord(source.notifications) ? source.notifications : {}
  const identity = isRecord(source.identity) ? source.identity : {}

  return appSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    ...source,
    version: SETTINGS_VERSION,
    presenceRefreshSeconds: clampPresenceRefreshSeconds(source.presenceRefreshSeconds),
    chatRetentionDays: clampChatRetentionDays(source.chatRetentionDays),
    presenceEngine: clampPresenceEngine(source.presenceEngine),
    identity: {
      ...DEFAULT_SETTINGS.identity,
      ...identity
    },
    notifications: {
      ...DEFAULT_SETTINGS.notifications,
      ...notifications
    }
  })
}

/** 将 presenceRefreshSeconds 夹紧到 [5,300]；缺失或非法时回退默认值。 */
function clampPresenceRefreshSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SETTINGS.presenceRefreshSeconds
  }
  const rounded = Math.round(value)
  return Math.min(PRESENCE_REFRESH_MAX_SECONDS, Math.max(PRESENCE_REFRESH_MIN_SECONDS, rounded))
}

/**
 * presenceEngine 的落盘兜底：只接受三态枚举，其余一律回退 'legacy'。
 *
 * 为什么不直接让 zod 拒载：手改 settings.json 写错一个字母就整份重置，
 * 代价（丢全部设置）远大于收益（一个调试开关写错）。与 chatRetentionDays 同一策略。
 */
export function clampPresenceEngine(value: unknown): AppSettings['presenceEngine'] {
  return value === 'shadow' || value === 'pure' ? value : 'legacy'
}

/**
 * 将 chatRetentionDays 夹紧到 [1,90]；缺失或非法时回退默认 7 天。
 *
 * 夹紧而不是拒载：老版本 settings.json 没有这个字段，拒载会让所有人丢设置。
 */
export function clampChatRetentionDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return CHAT_RETENTION_DEFAULT_DAYS
  }
  const rounded = Math.trunc(value)
  return Math.min(CHAT_RETENTION_MAX_DAYS, Math.max(CHAT_RETENTION_MIN_DAYS, rounded))
}

export class SettingsService {
  private readonly logger = new Logger('SettingsService')
  private settings: AppSettings = { ...DEFAULT_SETTINGS }
  private storedConfigPath: string | null = null
  private lastKnownHash: string | null = null

  constructor(
    private readonly paths: AppPaths,
    private readonly writeFile: SettingsFileWriter = atomicWriteFile
  ) {}

  async load(): Promise<AppSettings> {
    const content = await readTextIfExists(this.paths.getSettingsPath())
    if (!content) {
      this.settings = normalizeSettings(DEFAULT_SETTINGS)
      return this.get()
    }

    try {
      const stored = JSON.parse(content) as unknown
      if (isRecord(stored) && 'settings' in stored) {
        this.settings = normalizeSettings(stored.settings)
        this.storedConfigPath = typeof stored.configPath === 'string' ? stored.configPath : null
      } else {
        this.settings = normalizeSettings(stored)
      }
      this.lastKnownHash = await hashSettingsContent(content)
      this.paths.setConfigPath(this.storedConfigPath)
      return this.get()
    } catch (error) {
      this.logger.warn('设置文件解析失败，已备份并重置为默认设置', error)
      await backupFile(this.paths.getSettingsPath(), this.paths.getBackupDir(), 5)
      this.settings = normalizeSettings(DEFAULT_SETTINGS)
      return this.get()
    }
  }

  get(): AppSettings {
    return structuredClone(this.settings)
  }

  getConfigPath(): string | null {
    return this.storedConfigPath
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const currentContent = await readTextIfExists(this.paths.getSettingsPath())
    if (currentContent && this.lastKnownHash) {
      const currentHash = await hashSettingsContent(currentContent)
      if (currentHash !== this.lastKnownHash) {
        throw new Error('设置文件已被外部修改，请重新加载后再保存')
      }
    }

    const nextSettings = normalizeSettings({
      ...this.settings,
      ...patch,
      identity: patch.identity
        ? { ...this.settings.identity, ...patch.identity }
        : this.settings.identity,
      notifications: patch.notifications
        ? { ...this.settings.notifications, ...patch.notifications }
        : this.settings.notifications
    })

    await this.persist(nextSettings)
    this.settings = nextSettings
    return this.get()
  }

  async setConfigPath(configPath: string | null): Promise<void> {
    const previousConfigPath = this.storedConfigPath
    this.storedConfigPath = configPath
    this.paths.setConfigPath(configPath)
    try {
      await this.persist(this.settings)
    } catch (error) {
      this.storedConfigPath = previousConfigPath
      this.paths.setConfigPath(previousConfigPath)
      throw error
    }
  }

  private async persist(settings: AppSettings = this.settings): Promise<void> {
    const filePath = this.paths.getSettingsPath()
    await backupFile(filePath, this.paths.getBackupDir(), 5)

    const stored: StoredSettings = {
      schemaVersion: SETTINGS_VERSION,
      configPath: this.storedConfigPath,
      settings
    }
    const content = `${JSON.stringify(stored, null, 2)}\n`
    await this.writeFile(filePath, content)
    this.lastKnownHash = await hashSettingsContent(content)
  }
}

async function hashSettingsContent(content: string): Promise<string> {
  const { createHash } = await import('node:crypto')
  return createHash('sha256').update(content).digest('hex')
}

export function settingsPathFor(paths: AppPaths): string {
  return path.resolve(paths.getSettingsPath())
}
