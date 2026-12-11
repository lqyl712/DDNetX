/**
 * PresenceEngine —— 在线状态判定的纯函数内核。
 *
 * 三条硬约束（违反任一即评审阻塞，见 docs/architecture/PRESENCE-ENGINE-DESIGN.md 第六节）：
 *   1. 不 import 任何 IO：无 node:fs、无 node:sqlite、无 electron、无网络客户端
 *   2. 不 import 任何时间：无 Date、无 performance、无 setTimeout、无 Math.random
 *   3. 纯函数：相同输入必得相同输出；不改写入参，不持有模块级可变状态
 *
 * 这三条不是风格偏好，而是「结构上不可能再产出 bug」的前提：
 *   - 没有墙钟，判离线只取决于 missCount 与快照完整性，与刷新间隔解耦（E2）
 *   - 没有 IO，就能用「观测序列」直接单测状态机
 *   - 没有隐藏状态，version 单调闸门才能生效（E5）
 *
 * 判定规则见设计文档第三节的表，逐行实现于 applyMissing / applyPresent。
 */

/** 玩家三态。`unknown` 表示「这一轮没人看清」，既不是上线也不是离线。 */
export type PresencePhase = 'online' | 'unknown' | 'offline'

/** 单个玩家在某一个 version 上的状态快照（不可变）。 */
export interface TrackerItem {
  readonly identityId: string
  readonly name: string
  readonly clan: string
  readonly phase: PresencePhase
  /** 最后一次已知所在服务器；离线/未知时保留「最后已知」值，便于覆盖范围判定。 */
  readonly serverKey: string | null
  /** 最后一次真正被观测到的 version；0 表示从未被观测到。 */
  readonly lastSeenVersion: number
  /** 最后一次 phase / serverKey 发生变化的 version。 */
  readonly lastChangedVersion: number
  /** 连续未观测计数（仅 complete=true 或上次 server 落在 coveredKeys 内时累加）。 */
  readonly missCount: number
}

/** 整个在线状态在某个 version 上的快照。 */
export interface PresenceState {
  readonly version: number
  readonly items: ReadonlyMap<string, TrackerItem>
}

/**
 * 一条观测记录。
 *
 * `serverKey === null` 表示「观测了这个身份，但没有在任何服务器上看到它」，
 * 语义等价于 legacy 的 `matches: []`：不构成在线证据。
 */
export interface Observation {
  identityId: string
  name: string
  clan: string
  serverKey: string | null
}

/** 本轮快照的覆盖范围描述。 */
export interface SnapshotMeta {
  /** 逻辑时钟，严格单调；必须 >= 1（EMPTY_STATE.version = 0 作为哨兵）。 */
  version: number
  /** true = 全量快照，缺失即真的不在；false = 分片快照，缺失可能只是没覆盖到。 */
  complete: boolean
  /** complete=false 时本轮实际覆盖的 serverKey 集合；省略时视为覆盖范围未知（一律不判离线）。 */
  coveredKeys?: ReadonlySet<string>
}

export interface PresenceTransition {
  identityId: string
  name: string
  type: 'online' | 'offline' | 'unknown' | 'server-change'
  /** 转移后的 serverKey（offline/unknown 时是「最后已知服务器」）。 */
  serverKey: string | null
  previousServerKey: string | null
  fromPhase: PresencePhase
  toPhase: PresencePhase
}

export interface ReduceResult {
  state: PresenceState
  transitions: PresenceTransition[]
}

/** 离线去抖阈值：连续缺失多少次才判离线。与刷新间隔完全解耦。 */
export const DEFAULT_MISS_THRESHOLD = 2

/**
 * 初始状态。version = 0 是哨兵值：第一次 reduce 必须传入 >= 1 的 version，
 * 否则会被单调闸门挡掉（meta.version <= prev.version 直接返回 prev）。
 */
export const EMPTY_STATE: PresenceState = { version: 0, items: new Map<string, TrackerItem>() }

/**
 * 状态转移主函数。
 *
 * @param prev 上一轮状态
 * @param observations 本轮观测（同一 identityId 重复出现时后者覆盖前者）
 * @param meta 本轮快照版本与覆盖范围
 * @param missThreshold 连续缺失阈值，默认 DEFAULT_MISS_THRESHOLD
 */
export function reducePresence(
  prev: PresenceState,
  observations: Observation[],
  meta: SnapshotMeta,
  missThreshold: number = DEFAULT_MISS_THRESHOLD
): ReduceResult {
  // 不变式 2：version 严格单调。旧快照一律丢弃，防止乱序覆盖（E5 根因）。
  // 同一 version 重复调用也走这条路 —— 这就是不变式 3（幂等）。
  if (!Number.isFinite(meta.version) || meta.version <= prev.version) {
    return { state: prev, transitions: [] }
  }

  const version = meta.version
  const threshold = normalizeThreshold(missThreshold)
  const observed = new Map<string, Observation>()
  for (const observation of observations) {
    observed.set(observation.identityId, observation)
  }

  const transitions: PresenceTransition[] = []
  const items = new Map<string, TrackerItem>()

  // 1）已有身份：逐条按第三节的表判定
  for (const item of prev.items.values()) {
    const observation = observed.get(item.identityId)
    const present = observation !== undefined && observation.serverKey !== null
    items.set(
      item.identityId,
      present
        ? applyPresent(item, observation, version, transitions)
        : applyMissing(item, observation, meta, version, threshold, transitions)
    )
  }

  // 2）新身份：首次观测只建立状态，不产生转移（与 legacy 一致：启动不补发上线通知）
  for (const observation of observed.values()) {
    if (prev.items.has(observation.identityId)) {
      continue
    }
    items.set(observation.identityId, createItem(observation, version))
  }

  return { state: { version, items }, transitions }
}

/**
 * 从状态变化推断改名线索：找出同一时刻从某 server 消失的玩家。
 *
 * 用途：PresenceService 在观测到「新名字出现」时，用它找出「同时消失的旧名字」，
 * 作为 resolve(name, clan, { serverKey, vanishedName, version }) 的 context 参数。
 * 没有它，IdentityResolver 的改名推断永远达不到自动合并阈值（只传 name+clan 最高 0.6，
 * 阈值 0.9），detectRename 就恒返回 null，改名自动合并成为死代码。
 *
 * 配对规则（保守，宁可漏判不可错判）：
 *   - 消失者：prev 里 phase === 'online'，且本轮没有「serverKey 非 null 的观测」
 *   - 出现者：本轮新增 identityId（prev 里没有）且 serverKey 非 null
 *   - 按 serverKey 分组，**只有「该 server 恰好 1 个消失者 + 恰好 1 个出现者」才配对**；
 *     同服多对多一律视为歧义，不产出候选（与 detectRename 的「多候选项即放弃」一致）。
 *
 * 返回值只带消失者信息：同一 serverKey 至多一个候选，调用方按 serverKey 即可无歧义匹配。
 */
export function findVanishedCandidates(
  prev: PresenceState,
  observations: Observation[],
  meta: SnapshotMeta
): Array<{ vanishedIdentityId: string; vanishedName: string; serverKey: string; version: number }> {
  // 与 reducePresence 同一条闸门：过期快照不参与推断。
  if (!Number.isFinite(meta.version) || meta.version <= prev.version) {
    return []
  }

  const observed = new Map<string, Observation>()
  for (const observation of observations) {
    observed.set(observation.identityId, observation)
  }

  const vanishedByServer = new Map<string, string[]>()
  for (const item of prev.items.values()) {
    if (item.phase !== 'online' || item.serverKey === null) {
      continue
    }
    const observation = observed.get(item.identityId)
    if (observation !== undefined && observation.serverKey !== null) {
      continue
    }
    pushToBucket(vanishedByServer, item.serverKey, item.identityId)
  }

  const arrivalsByServer = new Map<string, string[]>()
  for (const observation of observed.values()) {
    if (observation.serverKey === null || prev.items.has(observation.identityId)) {
      continue
    }
    pushToBucket(arrivalsByServer, observation.serverKey, observation.identityId)
  }

  const candidates: Array<{
    vanishedIdentityId: string
    vanishedName: string
    serverKey: string
    version: number
  }> = []

  for (const [serverKey, vanishedIds] of vanishedByServer) {
    const arrivalIds = arrivalsByServer.get(serverKey)
    if (vanishedIds.length !== 1 || !arrivalIds || arrivalIds.length !== 1) {
      continue
    }
    const vanishedId = vanishedIds[0]
    const vanished = prev.items.get(vanishedId)
    if (!vanished) {
      continue
    }
    candidates.push({
      vanishedIdentityId: vanished.identityId,
      vanishedName: vanished.name,
      serverKey,
      version: meta.version
    })
  }

  return candidates
}

function pushToBucket(buckets: Map<string, string[]>, key: string, value: string): void {
  const bucket = buckets.get(key)
  if (bucket) {
    bucket.push(value)
    return
  }
  buckets.set(key, [value])
}

/** 本轮观测到（serverKey 非 null）：online / server-change / 无转移。 */
function applyPresent(
  item: TrackerItem,
  observation: Observation,
  version: number,
  transitions: PresenceTransition[]
): TrackerItem {
  const serverKey = observation.serverKey
  const next = {
    ...item,
    name: observation.name,
    clan: observation.clan,
    phase: 'online' as PresencePhase,
    serverKey,
    lastSeenVersion: version,
    missCount: 0
  }

  if (item.phase !== 'online') {
    // offline / unknown → online：一条 online 转移（换没换服不再叠加 server-change）
    transitions.push({
      identityId: item.identityId,
      name: observation.name,
      type: 'online',
      serverKey,
      previousServerKey: item.serverKey,
      fromPhase: item.phase,
      toPhase: 'online'
    })
    return { ...next, lastChangedVersion: version }
  }

  if (item.serverKey !== serverKey) {
    transitions.push({
      identityId: item.identityId,
      name: observation.name,
      type: 'server-change',
      serverKey,
      previousServerKey: item.serverKey,
      fromPhase: 'online',
      toPhase: 'online'
    })
    return { ...next, lastChangedVersion: version }
  }

  // 持续观测同一 server：只刷 lastSeenVersion，不产生转移
  return next
}

/** 本轮未观测到：覆盖范围判定 → 计数 → 三态收敛。 */
function applyMissing(
  item: TrackerItem,
  observation: Observation | undefined,
  meta: SnapshotMeta,
  version: number,
  threshold: number,
  transitions: PresenceTransition[]
): TrackerItem {
  const named: TrackerItem = {
    ...item,
    name: observation ? observation.name : item.name,
    clan: observation ? observation.clan : item.clan
  }

  // 已确认离线：缺失不再留痕（表里没有 offline 的缺失分支），保持幂等
  if (item.phase === 'offline') {
    return named
  }

  const covered = isCovered(item.serverKey, meta.coveredKeys)
  // 覆盖集合一旦给出，它就是「这一帧看过哪些服务器」的唯一事实来源。
  // complete 只回答「列表取全了没有」，回答不了「这些服务器看没看过」；
  // 因此 complete=true 但 coveredKeys 明确不含该 server 时，同样只能 unknown。
  //
  // 实测注记（2026-12-11）：当前 master 的 servers.json 里 1433 台全都带
  // info.clients（290 台非空、1143 台空数组，无一缺字段），空数组是「明确没人」，
  // 所以线上覆盖集合等于全集、本闸门不触发。它防的是分页/过滤/镜像等
  // 「只回了一部分服务器」的场景 —— 那时把「没看过」当「不在」就会假离线。
  const hasCoveredKeys = meta.coveredKeys !== undefined && meta.coveredKeys.size > 0
  /** 该 server 明确在 coveredKeys 里 —— 正面证据：这一帧确实看过它的玩家列表。 */
  const observed = covered
  /** 覆盖集合已给出、且明确不含该 server —— 负面证据：这一帧根本没看它。 */
  const definitelyUncovered = hasCoveredKeys && !observed

  // 表第 1 行：上次所在 server 未被覆盖（或分片快照且覆盖范围未知）→ unknown（绝不判离线）
  if (definitelyUncovered || (!meta.complete && !observed)) {
    if (item.phase === 'unknown') {
      return named
    }
    transitions.push({
      identityId: item.identityId,
      name: named.name,
      type: 'unknown',
      serverKey: item.serverKey,
      previousServerKey: item.serverKey,
      fromPhase: item.phase,
      toPhase: 'unknown'
    })
    return { ...named, phase: 'unknown', lastChangedVersion: version }
  }

  // 表第 2、3 行：complete=true，或分片快照但上次 server 确实被覆盖 → 计数
  const missCount = item.missCount + 1

  // unknown 收敛：拿到「可信的覆盖」就能把「未知」升级为「确认离线」，
  // 且必须曾经真的在线过（lastSeenVersion > 0），否则会给从未见过的玩家补发离线。
  //
  // 这里用 `meta.complete || observed` 而不是只看 complete：
  // complete=false 只表示「分页/过滤导致这一帧没取全」，**不**表示这些服务器没被看过。
  // 当 coveredKeys 明确包含该 server 时，那台服的 clients 这一帧确实被看到了，
  // 玩家不在里面 → offline 是有正面证据的结论；丢掉它等于系统性少报离线。
  if (item.phase === 'unknown' && (meta.complete || observed) && !definitelyUncovered && item.lastSeenVersion > 0) {
    transitions.push({
      identityId: item.identityId,
      name: named.name,
      type: 'offline',
      serverKey: item.serverKey,
      previousServerKey: item.serverKey,
      fromPhase: 'unknown',
      toPhase: 'offline'
    })
    return { ...named, phase: 'offline', missCount, lastChangedVersion: version }
  }

  if (missCount >= threshold) {
    // 从未真正在线过的身份（首次观测即缺失）不产出离线：给「启动时就看不见」的玩家
    // 补一条离线事件是假事件，与 legacy 的 initialized + lastSeenAt 判定一致。
    if (item.phase === 'unknown' && item.lastSeenVersion === 0) {
      return { ...named, missCount }
    }
    // 不变式 1（修正版）：offline 需要「可信的覆盖」——分页完整**或**该 server 被明确观测到，
    // 且不得被覆盖集合明确排除。旧版把它硬绑在 complete 上，等于丢弃 coveredKeys 提供的
    // 正面证据，在分片快照下系统性少报离线（与 legacy 行为不一致）。
    if ((meta.complete || observed) && !definitelyUncovered) {
      transitions.push({
        identityId: item.identityId,
        name: named.name,
        type: 'offline',
        serverKey: item.serverKey,
        previousServerKey: item.serverKey,
        fromPhase: item.phase,
        toPhase: 'offline'
      })
      return { ...named, phase: 'offline', missCount, lastChangedVersion: version }
    }
    // 既没有分页完整性、该 server 也没被观测到：计数照走，但只收敛到 unknown
    if (item.phase === 'unknown') {
      return { ...named, missCount }
    }
    transitions.push({
      identityId: item.identityId,
      name: named.name,
      type: 'unknown',
      serverKey: item.serverKey,
      previousServerKey: item.serverKey,
      fromPhase: item.phase,
      toPhase: 'unknown'
    })
    return { ...named, phase: 'unknown', missCount, lastChangedVersion: version }
  }

  return { ...named, missCount }
}

/** 新建身份：首次观测带 serverKey → online；不带 → unknown（与 legacy 启动态一致）。 */
function createItem(observation: Observation, version: number): TrackerItem {
  if (observation.serverKey === null) {
    return {
      identityId: observation.identityId,
      name: observation.name,
      clan: observation.clan,
      phase: 'unknown',
      serverKey: null,
      lastSeenVersion: 0,
      lastChangedVersion: version,
      missCount: 0
    }
  }
  return {
    identityId: observation.identityId,
    name: observation.name,
    clan: observation.clan,
    phase: 'online',
    serverKey: observation.serverKey,
    lastSeenVersion: version,
    lastChangedVersion: version,
    missCount: 0
  }
}

function isCovered(serverKey: string | null, coveredKeys: ReadonlySet<string> | undefined): boolean {
  if (serverKey === null || coveredKeys === undefined) {
    return false
  }
  return coveredKeys.has(serverKey)
}

function normalizeThreshold(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_MISS_THRESHOLD
  }
  return Math.max(1, Math.trunc(value))
}
