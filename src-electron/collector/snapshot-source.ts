/** 对外暴露的服务器成员（只保留快照层需要的字段，不含皮肤等展示细节）。 */
export interface ServerRecordClient {
  readonly name: string
  readonly clan: string
  readonly isPlayer: boolean
  readonly team?: number
  readonly score?: number
  readonly afk?: boolean
}

/** 单个服务器的不可变快照记录。 */
export interface ServerRecord {
  /** host:port 规范化键。 */
  readonly key: string
  readonly name: string
  readonly map: string
  readonly gameType: string
  readonly numClients: number
  readonly clients: ReadonlyArray<ServerRecordClient>
}

/** 一帧完整/增量的服务器集合快照。 */
export interface ServerSnapshot {
  /** 逻辑时钟版本号，单调递增。 */
  readonly version: number
  /** 采集时间戳（毫秒）。 */
  readonly takenAt: number
  /** 是否为完整快照（false 表示只覆盖部分服务器，diff 需保留快照外条目）。 */
  readonly complete: boolean
  readonly servers: ReadonlyMap<string, ServerRecord>
}

/** 两帧快照之间的差异，元素均为服务器 key。 */
export interface SnapshotDiff {
  added: string[]
  removed: string[]
  changed: string[]
}

export type Unsubscribe = () => void

/**
 * Strangler 接口：新的采集源按统一契约实现，
 * 现有 PresenceService 通过适配器接入，调用方无需感知实现差异。
 */
export interface SnapshotSource {
  readonly kind: 'full' | 'hot' | 'relay'
  start(): Promise<void>
  stop(): Promise<void>
  getLatest(): ServerSnapshot | null
  onSnapshot(cb: (s: ServerSnapshot, d: SnapshotDiff) => void): Unsubscribe
}

interface LegacyClientLike {
  name: string
  clan: string
  isPlayer: boolean
  team?: number
  score?: number
  afk?: boolean
}

interface LegacyServerLike {
  address: string
  addresses?: string[]
  name: string
  map: string
  gameType: string
  clients: ReadonlyArray<LegacyClientLike>
  playerCount?: number
  numClients?: number
}

interface LegacyProvider {
  getServers?: () => ReadonlyArray<LegacyServerLike> | null | undefined
  servers?: ReadonlyArray<LegacyServerLike> | null
  getLatest?: () => ReadonlyArray<LegacyServerLike> | null | undefined
}

const PROTOCOL_PREFIX = /^[a-z][a-z0-9.+-]*:\/\//i

/**
 * 规范化服务器地址为 host:port 小写键。
 * 兼容残留的 tw-0.6+udp:// 前缀、大写主机名、首尾空白，以及 IPv6 字面量 [::1]:8303。
 */
export function toServerKey(address: string): string {
  const trimmed = String(address ?? '').trim()
  if (!trimmed) {
    return ''
  }

  const withoutProtocol = trimmed.replace(PROTOCOL_PREFIX, '')
  const separator = withoutProtocol.lastIndexOf(':')
  if (separator < 0) {
    return withoutProtocol.toLowerCase()
  }

  const host = withoutProtocol.slice(0, separator).toLowerCase()
  const port = withoutProtocol.slice(separator + 1).trim()
  if (!host) {
    return withoutProtocol.toLowerCase()
  }
  if (!port) {
    return host
  }

  const numericPort = Number(port)
  const normalizedPort = Number.isInteger(numericPort) && numericPort > 0 && numericPort <= 65535
    ? String(numericPort)
    : port.toLowerCase()

  return host + ':' + normalizedPort
}

/**
 * 成员的比较键：每个成员序列化成固定顺序的 JSON 元组后排序再拼接，
 * 因此成员顺序变化不影响签名，只有成员集合或字段变化才会变。
 */
function clientSignature(clients: ReadonlyArray<ServerRecordClient>): string {
  const tokens = clients.map((client) =>
    JSON.stringify([
      client.name,
      client.clan,
      client.isPlayer,
      client.team ?? null,
      client.score ?? null,
      client.afk ?? null
    ])
  )
  tokens.sort()
  return tokens.join(',')
}

function isMeaningfulDiff(prev: ServerRecord, next: ServerRecord): boolean {
  if (prev.numClients !== next.numClients) {
    return true
  }
  if (prev.name !== next.name || prev.map !== next.map || prev.gameType !== next.gameType) {
    return true
  }
  return clientSignature(prev.clients) !== clientSignature(next.clients)
}

/**
 * 比较两帧快照。纯函数，不修改入参。
 *
 * 判定规则：
 * - prev 为 null 时全部视为 added；
 * - 按 key 比较：新增 / 移除 / 内容变化（名称、地图、游戏类型、人数、成员集合）；
 * - clients 先按 name + clan 排序再比较，成员顺序变化不算 changed。
 */
export function diffSnapshots(prev: ServerSnapshot | null, next: ServerSnapshot): SnapshotDiff {
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []

  if (!prev) {
    for (const key of next.servers.keys()) {
      added.push(key)
    }
    return { added, removed, changed }
  }

  for (const [key, server] of next.servers) {
    const previous = prev.servers.get(key)
    if (!previous) {
      added.push(key)
      continue
    }
    if (isMeaningfulDiff(previous, server)) {
      changed.push(key)
    }
  }

  for (const key of prev.servers.keys()) {
    if (!next.servers.has(key)) {
      removed.push(key)
    }
  }

  return { added, removed, changed }
}

/**
 * 把现有服务（PresenceService 等）适配成 SnapshotSource。
 *
 * 只读包装，不改变被包装服务的行为：
 * - start/stop 仅标记状态，不触发被包装服务的启动或停止；
 * - publish() 由调用方在拿到服务器列表后手动推送，避免隐式轮询。
 */
export class LegacySnapshotSource implements SnapshotSource {
  readonly kind: 'full' | 'hot' | 'relay'

  private readonly provider: LegacyProvider
  private readonly clock: { now(): number }
  private readonly listeners = new Set<(s: ServerSnapshot, d: SnapshotDiff) => void>()
  private latest: ServerSnapshot | null = null
  private running = false

  constructor(
    provider: LegacyProvider,
    opts: { kind?: 'full' | 'hot' | 'relay'; clock?: { now(): number } } = {}
  ) {
    this.provider = provider
    this.kind = opts.kind ?? 'full'
    this.clock = opts.clock ?? { now: () => Date.now() }
  }

  async start(): Promise<void> {
    this.running = true
  }

  async stop(): Promise<void> {
    this.running = false
  }

  getLatest(): ServerSnapshot | null {
    return this.latest
  }

  onSnapshot(cb: (s: ServerSnapshot, d: SnapshotDiff) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  /** 读取被包装服务的当前服务器列表并归一为快照；返回本次 diff。 */
  publish(complete = true): SnapshotDiff {
    const servers = this.readServers()
    const next: ServerSnapshot = {
      version: this.clock.now(),
      takenAt: Date.now(),
      complete,
      servers
    }
    const diff = diffSnapshots(this.latest, next)
    this.latest = next
    // 先快照监听器集合：回调里取消订阅不会打断本次派发。
    for (const cb of Array.from(this.listeners)) {
      cb(next, diff)
    }
    return diff
  }

  private readServers(): ReadonlyMap<string, ServerRecord> {
    let raw: ReadonlyArray<LegacyServerLike> | null | undefined
    if (typeof this.provider.getServers === 'function') {
      raw = this.provider.getServers()
    } else if (Array.isArray(this.provider.servers)) {
      raw = this.provider.servers
    } else if (typeof this.provider.getLatest === 'function') {
      raw = this.provider.getLatest()
    }

    const result = new Map<string, ServerRecord>()
    for (const server of raw ?? []) {
      const key = toServerKey(server.address)
      if (!key) {
        continue
      }
      const clients: ServerRecordClient[] = server.clients.map((client) => ({
        name: client.name,
        clan: client.clan,
        isPlayer: client.isPlayer,
        ...(client.team === undefined ? {} : { team: client.team }),
        ...(client.score === undefined ? {} : { score: client.score }),
        ...(client.afk === undefined ? {} : { afk: client.afk })
      }))
      result.set(key, {
        key,
        name: server.name,
        map: server.map,
        gameType: server.gameType,
        numClients: server.numClients ?? server.playerCount ?? clients.length,
        clients
      })
    }
    return result
  }
}
