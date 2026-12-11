import { z } from 'zod'
import type {
  AppSettings,
  ChatQuery,
  HistoryQuery,
  JoinServerRequest,
  MapQuery,
  OpenExternalRequest,
  RankQuery,
  ServerQuery,
  WatchPlayerInput
} from '@shared/contracts'

const safeText = z.string().trim().min(1).max(128)
const shortText = z.string().trim().max(64)
const offset = z.number().int().min(0).max(100_000).optional()
const force = z.boolean().optional()

/** presenceEngine 三态枚举：设置补丁与设置文件共用同一份定义，避免两处漂移。 */
export const presenceEngineSchema = z.enum(['legacy', 'shadow', 'pure'])

export const watchPlayerInputSchema = z.object({
  name: safeText,
  clan: shortText.optional(),
  category: shortText.optional(),
  note: z.string().trim().max(500).optional(),
  enabled: z.boolean().optional(),
  starred: z.boolean().optional(),
  starGroup: shortText.optional()
})

export const watchPlayerPatchSchema = watchPlayerInputSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  '至少提供一个要更新的字段'
)

export const settingsPatchSchema = z
  .object({
    locale: z.literal('zh-CN').optional(),
    theme: z.enum(['light', 'dark', 'system']).optional(),
    identity: z
      .object({
        playerName: safeText,
        clan: shortText,
        source: z.enum(['config', 'manual'])
      })
      .optional(),
    watchlistMode: z.enum(['independent', 'config']).optional(),
    dataSourceMode: z.enum(['auto', 'official', 'mirror', 'offline']).optional(),
    serverRefreshSeconds: z.number().int().min(30).max(86_400).optional(),
    playerRefreshSeconds: z.number().int().min(30).max(86_400).optional(),
    mapRefreshSeconds: z.number().int().min(60).max(86_400).optional(),
    rankRefreshSeconds: z.number().int().min(60).max(86_400).optional(),
    presenceRefreshSeconds: z.number().int().min(5).max(300).optional(),
    renameBlacklist: z
      .array(z.object({ name: safeText, clan: shortText }))
      .max(200)
      .optional(),
    minimizeToTray: z.boolean().optional(),
    startAtLogin: z.boolean().optional(),
    notifications: z
      .object({
        enabled: z.boolean().optional(),
        online: z.boolean().optional(),
        offline: z.boolean().optional(),
        serverChange: z.boolean().optional(),
        milestones: z.boolean().optional(),
        finishes: z.boolean().optional(),
        quietHoursEnabled: z.boolean().optional(),
        quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
        quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional()
      })
      .optional(),
    fullPlayerIndexEnabled: z.boolean().optional(),
    historyRetentionDays: z.number().int().min(1).max(3650).optional(),
    chatRetentionDays: z.number().int().min(1).max(90).optional(),
    joinPreferred: z.enum(['ddnet', 'steam', 'auto']).optional(),
    autoUpdateEnabled: z.boolean().optional(),
    presenceEngine: presenceEngineSchema.optional()
  })
  .strict()

export const serverQuerySchema = z
  .object({
    search: z.string().trim().max(128).optional(),
    location: z.string().trim().max(32).optional(),
    community: z.string().trim().max(32).optional(),
    gameType: z.string().trim().max(64).optional(),
    map: z.string().trim().max(128).optional(),
    onlineOnly: z.boolean().optional(),
    // 必须与 shared/contracts.ts 的 ServerSort 完全一致。
    // 'ping' 由客户端实测延迟决定（后端无此数据，排序时退化为人数序），
    // 但它确实是合法的前端排序值 —— 漏掉会被 zod 直接拒绝，用户切到「延迟」就报错。
    sort: z.enum(['players', 'ping', 'name', 'location']).optional(),
    // 上限覆盖 DDNet 官方 master 的全部服务器（当前约 1.4k，留出余量）。
    limit: z.number().int().min(1).max(5000).optional(),
    offset,
    force
  })
  .strict()

export const mapQuerySchema = z
  .object({
    search: z.string().trim().max(128).optional(),
    type: z.string().trim().max(64).optional(),
    difficulty: z.number().int().min(1).max(10).optional(),
    mapper: z.string().trim().max(128).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    offset,
    force
  })
  .strict()

export const rankQuerySchema = z.object({
  type: z.enum(['points', 'team', 'rank', 'yearly', 'monthly', 'weekly']),
  region: z.string().trim().regex(/^[a-zA-Z]{3}$/).optional(),
  search: z.string().trim().max(128).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset,
  force
})

export const historyQuerySchema = z
  .object({
    playerName: z.string().trim().max(128).optional(),
    type: z.enum(['online', 'offline', 'server-change', 'rename', 'finish', 'rank-milestone']).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    offset
  })
  .strict()

export const chatQuerySchema = z
  .object({
    // 名字模糊匹配，空串等价于不过滤，所以这里允许空串。
    name: z.string().trim().max(128).optional(),
    channel: z.enum(['all', 'team', 'whisper', 'server', 'client']).optional(),
    // from/to 与 at_iso 比较，必须是完整 ISO8601。
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset
  })
  .strict()

export const openExternalRequestSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((value) => new URL(value).protocol === 'https:', '仅允许 HTTPS 链接')
  })
  .strict()

export const joinServerRequestSchema = z.object({
  addresses: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(255)
        .refine(
          (value) => /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9._-]+):\d{1,5}$/.test(value),
          '服务器地址必须是 host:port'
        )
    )
    .min(1)
    .max(8),
  preferred: z.enum(['ddnet', 'steam', 'auto'])
})

export function parseWatchPlayerInput(value: unknown): WatchPlayerInput {
  return watchPlayerInputSchema.parse(value)
}

export function parseSettingsPatch(value: unknown): Partial<AppSettings> {
  return settingsPatchSchema.parse(value) as Partial<AppSettings>
}

export function parseServerQuery(value: unknown): ServerQuery {
  return serverQuerySchema.parse(value ?? {}) as ServerQuery
}

/**
 * ping 地址格式：host:port，host 允许 IPv4 / 域名 / 下划线，IPv6 用方括号包裹。
 *
 * 为什么必须校验：ServerPingService 会为每个地址开 UDP 探测并做 DNS 解析，
 * 渲染进程传进来一个任意字符串（例如整条 URL 或空端口）会变成一次无效的外网请求，
 * 既浪费配额也让「延迟列」出现莫名其妙的 timeout。非法地址在 IPC 边界直接拒绝。
 *
 * 端口范围（1-65535）不在这里重复校验：ServerPingService.parsePingTarget 已经兜底，
 * 这里只保证「结构上确实是 host:port」，避免两处范围校验写歪。
 */
const PING_ADDRESS_PATTERN = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9._-]+):\d{1,5}$/

export const serverPingAddressSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => PING_ADDRESS_PATTERN.test(value), '服务器地址必须是 host:port')

// 单次 UDP 探测的地址上限：覆盖官方 master 的全部服务器，同时约束并发与报文量。
export const serverPingAddressesSchema = z.array(serverPingAddressSchema).max(1500)

export function parseServerPingAddresses(value: unknown): string[] {
  return serverPingAddressesSchema.parse(value ?? [])
}

export function parseMapQuery(value: unknown): MapQuery {
  return mapQuerySchema.parse(value ?? {}) as MapQuery
}

export function parseRankQuery(value: unknown): RankQuery {
  return rankQuerySchema.parse(value) as RankQuery
}

export function parseHistoryQuery(value: unknown): HistoryQuery {
  return historyQuerySchema.parse(value ?? {}) as HistoryQuery
}

export function parseChatQuery(value: unknown): ChatQuery {
  return chatQuerySchema.parse(value ?? {}) as ChatQuery
}

export function parseOpenExternalRequest(value: unknown): OpenExternalRequest {
  return openExternalRequestSchema.parse(value)
}

export function parseJoinServerRequest(value: unknown): JoinServerRequest {
  return joinServerRequestSchema.parse(value)
}
