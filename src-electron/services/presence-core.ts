/**
 * Presence 核心类型、去抖阈值与身份映射。
 *
 * 从 Presence.ts 抽出的纯数据层：只有类型、常量和纯函数，没有 IO、没有状态。
 * 拆出来的原因很实际——PresenceService / PresenceProjector / PresenceSideEffects
 * 三个模块都要引用这些类型，若留在 Presence.ts 里会形成环形 import。
 *
 * 对外接口不变：Presence.ts 仍然把这里的所有导出原样再导出，
 * 现有调用方（AppContext、测试）无需改动 import 路径。
 */
import type { PresenceMatch, PresenceState } from '@shared/contracts'

export interface PresenceObservation {
  playerId: number
  name: string
  clan: string
  matches: PresenceMatch[]
}

/**
 * 转换类型。
 *
 * `unknown` 表示「本次数据源不足以判断」：分片快照（complete = false）里玩家缺失，
 * 但他上一次所在的服务器根本不在本次覆盖范围内，因此既不能判在线也不能判离线。
 * 触发场景是分页/过滤/镜像只回了一部分服务器（见 E1-BASELINE 的历史数据）。
 * 实测注记（2026-12-11）：当前 master 的 servers.json 里 1433 台全都带 info.clients，
 * 因此线上一次全量拉取时「缺字段」分支不触发。但注意**空数组 ≠ 明确没人**：
 * 对照实验显示「刚变空」的服务器里 45.2% 实际有人（过期数据或查询失败），
 * 空数组是不可证伪的。所以「在覆盖集合里」只是判离线的必要条件，不是充分条件 ——
 * 充分条件还需要叠加「该服列表近期无空窗」，见 missThresholdFor 的注释。
 */
export type PresenceTransitionType = 'online' | 'offline' | 'unknown' | 'server-change'

/**
 * 本次观测的覆盖范围描述。
 *
 * - `complete: true`：全量快照，玩家缺失 = 真的不在任何服务器上。
 * - `complete: false`：分片/部分快照，缺失可能只是「没被观测到」。
 *   `servers` 给出本次实际覆盖的服务器地址；未提供时视为覆盖范围未知（一律不判离线）。
 */
export interface SnapshotCoverage {
  complete: boolean
  servers?: ReadonlySet<string>
}

/**
 * 全量快照：判离线的**必要**覆盖形态（不是充分条件）。
 *
 * 满足它只说明「这一帧把服务器列表取全了、且数据源返回过 clients」，
 * 不说明这些 clients 是新鲜的 —— 空数组仍可能是过期数据或查询失败。
 * 充分性还要叠加时间维度的去抖，见 MISS_DEBOUNCE_WINDOW_MS。
 */
export const FULL_SNAPSHOT: SnapshotCoverage = { complete: true }

export interface PresenceTransition {
  playerId: number
  /**
   * 稳定身份标识。
   *
   * legacy 引擎不产出 identity（它只有 playerId），因此该字段在 legacy 驱动下为 null；
   * 纯引擎驱动时填入 `legacy-watch-<playerId>`，让「改名不撕裂身份」这类能力可以往上传递。
   * 加可选字段而不是替换 playerId，是为了让双引擎在同一份 transition 形状上可比。
   */
  identityId?: string | null
  name: string
  type: PresenceTransitionType
  match: PresenceMatch | null
  previous: PresenceMatch | null
  notify: boolean
  changedAt: string
}

/** 离线去抖默认阈值（默认 2 次缺失）。 */
export const DEFAULT_MISS_THRESHOLD = 2

/**
 * 目标去抖窗口：无论刷新间隔多快，都要持续缺失约 180s 才判定离线。
 *
 * ── 为什么是 180s（2026-12-11 实测，master1.ddnet.org） ──────────────────
 *
 * 旧值 15_000 是**假离线最直接的可量化成因**：它比上游空窗的 P90（116 秒）
 * 短约 8 倍。也就是说，服务器列表的一次正常抖动（几十秒到两分钟）就足以
 * 让一个还在游戏里的玩家被判离线。
 *
 * 测量数据：
 *   - 45 轮 × 4 秒跟踪 1440 台：**202 台**期间出现过空列表，
 *     空窗 **P90 = 116 秒、最长 164 秒**；
 *   - 对照实验（UDP 直查）：转移组（上一轮非空、这一轮变空）31 台有响应中
 *     **14 台实际有人（45.2%）**；对照组（连续两轮都为空）28 台中仅 1 台（3.6%）。
 *     12.5 倍差异 → 「刚变空」的空列表至少一半是过期数据或 master 查询失败；
 *   - 60 台「变空」的服务器，130 秒内 26 台恢复，恢复延迟中位数 21.9 秒、
 *     最大 141.5 秒，**其中 10 台恢复后玩家名单与掉线前完全一致**。
 *
 * 180_000 覆盖实测最长空窗（164 秒）并留出余量。这是**用户明确选择的取向**
 * （「宁慢勿错」）：宁可让一个真的离开的玩家在列表里多显示几分钟在线，
 * 也绝不把正在游戏的人显示成离线。
 *
 * 代价：真正的离线事件最多延迟 180 秒才产生通知。这是刻意接受的。
 */
const MISS_DEBOUNCE_WINDOW_MS = 180_000

/** 依据刷新间隔计算自适应离线去抖阈值。 */
export function missThresholdFor(intervalMs: number): number {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    return DEFAULT_MISS_THRESHOLD
  }
  return Math.max(DEFAULT_MISS_THRESHOLD, Math.round(MISS_DEBOUNCE_WINDOW_MS / intervalMs))
}

/** backfill 生成 legacy identity 的前缀，见 identity/backfill.ts（`legacy-watch-<watch_players.id>`）。 */
const LEGACY_IDENTITY_PREFIX = 'legacy-watch-'

/**
 * playerId → identityId。
 *
 * 阶段 D 只处理 backfill 产生的 identity，因此映射是确定的单向函数：
 * 不需要额外的分配表，也不会出现「一个 playerId 对应多个 identity」的歧义。
 */
export function toIdentityId(playerId: number): string {
  return LEGACY_IDENTITY_PREFIX + playerId
}

/**
 * identityId → playerId。非 legacy 前缀（未来 resolver 新建的 uuid identity）返回 null：
 * 这类身份没有兼容期 playerId，双引擎对比时必须显式跳过，不能瞎猜。
 */
export function toPlayerId(identityId: string): number | null {
  const matched = /^legacy-watch-(\d+)$/.exec(identityId)
  return matched ? Number(matched[1]) : null
}

/** 双引擎差异条目：某个身份上「旧实现有、新引擎没有」或反之。 */
export interface TransitionDiff {
  identityId: string
  legacyType: string | null
  pureType: string | null
}

/**
 * 对比两份 transitions，返回语义差异。
 *
 * 归一化规则：把 legacy 的 `playerId` 换算成 identityId，再按 (identityId, type) 组成集合比较。
 * 因此对比结果与转移顺序、条数重复无关，只反映「谁产出了什么类型的事件」。
 *
 * 一致 → 空数组；类型不同 → 同 identityId 下两条（各缺一边）；单边缺失 → 一条。
 */
export function diffTransitions(
  legacy: ReadonlyArray<{ playerId: number; type: string }>,
  pure: ReadonlyArray<{ identityId: string; type: string }>
): TransitionDiff[] {
  const legacyTypes = groupTypes(
    legacy.map((entry) => ({ identityId: toIdentityId(entry.playerId), type: entry.type }))
  )
  const pureTypes = groupTypes(
    pure.map((entry) => ({ identityId: entry.identityId, type: entry.type }))
  )

  const identityIds = new Set<string>([...legacyTypes.keys(), ...pureTypes.keys()])
  const diffs: TransitionDiff[] = []

  for (const identityId of [...identityIds].sort()) {
    const left = legacyTypes.get(identityId) ?? new Set<string>()
    const right = pureTypes.get(identityId) ?? new Set<string>()
    for (const type of [...left].sort()) {
      if (!right.has(type)) {
        diffs.push({ identityId, legacyType: type, pureType: null })
      }
    }
    for (const type of [...right].sort()) {
      if (!left.has(type)) {
        diffs.push({ identityId, legacyType: null, pureType: type })
      }
    }
  }

  return diffs
}

function groupTypes(
  entries: ReadonlyArray<{ identityId: string; type: string }>
): Map<string, Set<string>> {
  const grouped = new Map<string, Set<string>>()
  for (const entry of entries) {
    const bucket = grouped.get(entry.identityId)
    if (bucket) {
      bucket.add(entry.type)
    } else {
      grouped.set(entry.identityId, new Set([entry.type]))
    }
  }
  return grouped
}

/** 三态判定结果（供 tracker 与 projector 共用，避免重复定义）。 */
export type PresencePhaseLike = PresenceState
