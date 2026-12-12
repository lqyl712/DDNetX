import * as cheerio from 'cheerio'
import type {
  ActivityDay,
  FinishRecord,
  LatestFinish,
  MapDetail,
  MapQuery,
  MapQueryResult,
  MapSummary,
  PlayerDetail,
  PlayerMapProgress,
  PlayerMapTypeProgress,
  PlayerSearchResult,
  PlayerSummary,
  RankEntry,
  RankQuery,
  RankQueryResult,
  RankValue,
  ServerClient,
  ServerInfo,
  ServerQuery,
  ServerQueryResult,
  ServerSort
} from '@shared/contracts'
import { AppException } from '../utils/result'
import { Logger } from '../utils/logger'
import { isRecord, nullableNumber, optionalNumber, toNumber } from '../utils/parse'
import type { HttpClient } from './HttpClient'
import type { PlayerIndexSearchResult } from './PlayerIndex'
import { SourceRouter, buildEndpoint, normalizeSearchQuery } from './SourceRouter'
import type { SettingsService } from './Settings'

interface PlayerIndexSearch {
  search(query: string): Promise<PlayerIndexSearchResult>
}

/** 未显式指定 limit 时返回的服务器条数；服务器页会请求全量。 */
const DEFAULT_SERVER_LIMIT = 100

/** 规范化服务器地址为 host:port 小写键（与 collector/snapshot-source.ts 的 toServerKey 口径一致）。 */
function toServerKeyOf(address: string): string {
  const trimmed = String(address ?? '').trim()
  if (!trimmed) {
    return ''
  }
  const withoutProtocol = trimmed.replace(/^[a-z][a-z0-9.+-]*:\/\//i, '')
  const separator = withoutProtocol.lastIndexOf(':')
  if (separator <= 0) {
    return withoutProtocol.toLowerCase()
  }
  const host = withoutProtocol.slice(0, separator).toLowerCase()
  const port = withoutProtocol.slice(separator + 1)
  return host + ':' + String(Number(port) || port)
}

export class DdnetApiService {
  private readonly router = new SourceRouter()
  private readonly logger = new Logger('DdnetApiService')

  constructor(
    private readonly http: HttpClient,
    private readonly settings: SettingsService,
    private readonly playerIndex: PlayerIndexSearch
  ) {}

  /**
   * 拉取服务器列表。
   *
   * `ttlMs` 单独暴露的原因：presence 需要按自己的节拍（默认 5s）刷新，
   * 而服务器页按 serverRefreshSeconds（默认 60s）。两者共用 'servers' 缓存键时，
   * 谁写谁决定过期时间，所以 presence 走独立缓存键（见 cacheKey 参数）。
   */
  async getServers(query: ServerQuery = {}, options: { ttlMs?: number; cacheKey?: string } = {}): Promise<ServerQueryResult> {
    const result = await this.http.request<unknown>({
      cacheKey: options.cacheKey ?? 'servers',
      attempts: this.attempts('servers'),
      parse: 'json',
      timeoutMs: 20_000,
      ttlMs: options.ttlMs ?? this.settings.get().serverRefreshSeconds * 1000,
      force: query.force
    })

    const records = extractServerRecords(result.data)
    const mapped = records.map(mapServer)
    const filtered = mapped.filter((server) => matchesServerQuery(server, query))
    const sorted = sortServers(filtered, query.sort ?? 'players')
    const offset = Math.max(0, query.offset ?? 0)
    const limit = query.limit ?? DEFAULT_SERVER_LIMIT

    // ── 覆盖范围：两件不同的事，必须分开算 ──────────────────────────────
    //
    // 1) 分页完整性（paginatedComplete）：只回答「我有没有把整个列表取回来」。
    //    由 limit/offset/过滤条件推导，与 info.clients 有没有返回**毫无关系**。
    //
    // 2) 数据源真实覆盖（reportedKeys）：回答「哪些服务器的玩家列表这一帧是可信的」。
    //    只有 info.clients 是数组（哪怕空数组）的服务器才算被 master 报告过。
    //
    // 旧实现把这两件事混成一条「sorted.length <= limit」，而 Presence 传的是
    // limit: 100_000 —— 1433 台永远小于它，于是 complete 恒为 true，
    // 「这一帧没看见某个玩家」被直接判成「玩家离线」。那不是覆盖度判定，是常量。
    const hasFilter = Boolean(
      query.search || query.location || query.community || query.gameType || query.map || query.onlineOnly
    )
    const paginatedComplete = !hasFilter && offset === 0 && sorted.length <= limit
    // 注意：这个 filter 在当前官方数据源上**过滤不掉任何一台**。
    // 2026-12-11 实测：真实 master1.ddnet.org 的 servers.json 里 1433 台服务器
    // 的 info.clients 全部存在（290 台非空、1143 台空数组，没有一台缺字段），
    // 空数组同样算「已报告」，于是 reportedCount === 服务器总数。
    // 它保留下来是判别能力储备（未来缺字段的数据源 / 镜像 / 0.7 服务器），
    // 不要以为它能筛掉「不可信」的服务器 —— 目前它一台都筛不掉。
    const reportedKeys = sorted
      .filter((server) => server.clientsReported)
      .map((server) => toServerKeyOf(server.address))
    const reportedCount = reportedKeys.length
    // 一帧里连一台服务器的 clients 都没拿到时，这份数据不能支撑任何离线判定。
    const complete = paginatedComplete && reportedCount > 0
    const page = sorted.slice(offset, offset + limit)

    return {
      servers: page,
      total: sorted.length,
      updatedAt: result.updatedAt,
      source: result.source === 'mirror' ? 'mirror' : result.source === 'cache' ? 'cache' : 'official',
      complete,
      // coveredKeys 保持旧语义：分页不完整时的覆盖键，勿与 reportedKeys 混用。
      coveredKeys: paginatedComplete ? undefined : page.map((server) => toServerKeyOf(server.address)),
      reportedKeys,
      reportedCount
    }
  }

  /**
   * 按地址查单台服务器；找不到或缓存未就绪都返回 null。
   *
   * 设计约束（重要）：**绝不发起网络请求**。
   * 服务器详情页是从好友列表点进来的，用户此刻关心的是「这个人所在的服」；
   * 为了一个详情页再拉一次 1433 台的 servers.json 是荒唐的流量浪费。
   * 因此这里只读既有缓存，查不到就让调用方显示「暂无该服务器信息」。
   *
   * 为什么不复用 getServers()：它会在缓存缺失时真的去请求（还带 20s 超时）。
   * 详情页不应因为「刚启动还没拉过列表」而卡住或触发一次全量拉取。
   *
   * 地址比较用 toServerKeyOf 规范化：好友匹配拿到的 serverAddress 来自
   * servers.json 的 addresses[0]（已剥掉 tw-0.6+udp:// 前缀），但大小写、
   * 端口前导零、甚至用户手输的地址都可能不同，逐字比较会漏匹配。
   */
  async getServer(address: string): Promise<ServerInfo | null> {
    const target = toServerKeyOf(address)
    if (!target) {
      return null
    }

    // presence 与服务器页共用同一个底层数据，但缓存键不同（见 getServers 的 ttlMs 注释）。
    // 两个键都查一遍：presence 键更新更频繁（默认 5s），服务器页键更完整。
    for (const cacheKey of ['servers', 'servers:presence']) {
      const cached = this.readServersFromCache(cacheKey)
      if (!cached) {
        continue
      }
      const found = cached.find((server) => toServerKeyOf(server.address) === target)
      if (found) {
        return found
      }
    }
    return null
  }

  /**
   * 从缓存行里解出服务器列表；缓存缺失、损坏、结构不符都返回 null。
   *
   * 全部包在 try/catch 里：详情页查询不能因为一条坏缓存把整页打崩。
   */
  private readServersFromCache(cacheKey: string): ServerInfo[] | null {
    try {
      const row = this.http.readCache(cacheKey)
      if (!row) {
        return null
      }
      const parsed: unknown = JSON.parse(row.body)
      const records = extractServerRecords(parsed)
      return records.map(mapServer)
    } catch (error) {
      this.logger.warn('读取服务器缓存失败（详情页将显示为空）', { cacheKey }, error)
      return null
    }
  }

  async searchPlayers(query: string): Promise<PlayerSearchResult> {
    const normalized = normalizeSearchQuery(query)
    if (!normalized) {
      throw new AppException('INVALID_PLAYER_NAME', '请输入玩家名称')
    }

    if (this.settings.get().fullPlayerIndexEnabled) {
      const indexed = await this.playerIndex.search(normalized)
      if (indexed.ready) {
        return {
          player: indexed.player,
          top10: indexed.top10,
          source: 'local'
        }
      }
    }

    const result = await this.http.request<unknown>({
      cacheKey: `player-search:${normalized}`,
      attempts: this.attempts('player-search', { query: normalized }),
      parse: 'json',
      ttlMs: this.settings.get().playerRefreshSeconds * 1000
    })

    return {
      ...normalizePlayerSearchResponse(result.data, query),
      source: result.source === 'mirror' ? 'mirror' : result.source === 'official' ? 'official' : 'cache'
    }
  }

  async getPlayer(name: string, force = false): Promise<PlayerDetail> {
    const normalized = name.trim()
    if (!normalized) {
      throw new AppException('INVALID_PLAYER_NAME', '请输入玩家名称')
    }

    const result = await this.http.request<unknown>({
      cacheKey: `player:${normalizeSearchQuery(normalized)}`,
      attempts: this.attempts('player-detail', { name: normalized }),
      parse: 'json',
      ttlMs: this.settings.get().playerRefreshSeconds * 1000,
      force
    })

    const detail = mapPlayerDetail(
      result.data,
      normalized,
      result.source === 'cache' ? 'cache' : 'official',
      result.updatedAt
    )

    if (!detail.skin) {
      const skin = await this.fetchMirrorSkin(normalized, force)
      if (skin) {
        detail.skin = skin
      }
    }

    return detail
  }

  private async fetchMirrorSkin(name: string, force = false): Promise<PlayerDetail['skin']> {
    const mode = this.settings.get().dataSourceMode
    if (mode === 'offline' || mode === 'official') {
      return null
    }
    try {
      const result = await this.http.request<unknown>({
        cacheKey: `player-skin:${normalizeSearchQuery(name)}`,
        attempts: [{ source: 'mirror', url: buildEndpoint('player-detail', 'mirror', { name }) }],
        parse: 'json',
        ttlMs: this.settings.get().playerRefreshSeconds * 1000,
        force
      })
      return extractSkin(result.data)
    } catch (error) {
      this.logger.warn(`镜像皮肤获取失败，回退为无皮肤：${name}`, error)
      return null
    }
  }

  async getMaps(query: MapQuery = {}): Promise<MapQueryResult> {
    const result = await this.http.request<unknown>({
      cacheKey: 'maps',
      attempts: this.attempts('maps'),
      parse: 'json',
      timeoutMs: 30_000,
      ttlMs: this.settings.get().mapRefreshSeconds * 1000,
      force: query.force
    })

    const records = extractRecords(result.data, ['result', 'maps'])
    const maps = records.map(mapMapSummary).filter((map) => matchesMapQuery(map, query))
    const offset = query.offset ?? 0
    const limit = query.limit ?? 100

    return {
      maps: maps.slice(offset, offset + limit),
      total: maps.length,
      updatedAt: result.updatedAt,
      source: result.source === 'mirror' ? 'mirror' : result.source === 'cache' ? 'cache' : 'official'
    }
  }

  async getMap(name: string, force = false): Promise<MapDetail> {
    const normalized = name.trim()
    if (!normalized) {
      throw new AppException('INVALID_MAP_NAME', '请输入地图名称')
    }

    const result = await this.http.request<unknown>({
      cacheKey: `map:${normalizeSearchQuery(normalized)}`,
      attempts: this.attempts('map-detail', { map: normalized }),
      parse: 'json',
      ttlMs: this.settings.get().mapRefreshSeconds * 1000,
      force
    })

    return mapMapDetail(result.data, normalized)
  }

  async getRanks(query: RankQuery): Promise<RankQueryResult> {
    const result = await this.http.request<string>({
      cacheKey: `ranks:${query.region ?? 'global'}`,
      attempts: this.attempts('ranks', { region: query.region }),
      parse: 'text',
      ttlMs: this.settings.get().rankRefreshSeconds * 1000,
      force: query.force
    })

    const parsed = parseRankHtml(result.data)
    const allEntries = parsed.ranks[query.type]
    const filtered = query.search
      ? allEntries.filter((entry) =>
          entry.name.toLocaleLowerCase().includes(query.search!.trim().toLocaleLowerCase())
        )
      : allEntries
    const offset = query.offset ?? 0
    const limit = query.limit ?? 500

    return {
      entries: filtered.slice(offset, offset + limit),
      total: query.type === 'points' ? parsed.totalPoints || filtered.length : filtered.length,
      updatedAt: parsed.updatedAt || result.updatedAt,
      source: result.source === 'cache' ? 'cache' : 'official'
    }
  }

  async getLatest(force = false): Promise<LatestFinish[]> {
    const result = await this.http.request<unknown>({
      cacheKey: 'latest',
      attempts: this.attempts('latest'),
      parse: 'json',
      ttlMs: 3_000,
      force
    })

    return extractRecords(result.data, ['result', 'latest'])
      .slice(0, 50)
      .map(mapLatestFinish)
  }

  async getSkins(): Promise<Array<{ name: string; type: string; ext: string }>> {
    const result = await this.http.request<unknown>({
      cacheKey: 'skins',
      attempts: this.attempts('skins'),
      parse: 'json',
      ttlMs: 24 * 60 * 60_000
    })

    const value =
      isRecord(result.data) && Array.isArray(result.data.skins)
        ? result.data.skins
        : extractRecords(result.data, ['result', 'skins'])

    return value
      .filter(isRecord)
      .map((skin) => ({
        name: String(skin.name ?? ''),
        type: String(skin.type ?? 'normal'),
        ext: String(skin.imgtype ?? 'png')
      }))
      .filter((skin) => skin.name)
  }

  private attempts(
    kind: Parameters<SourceRouter['attempts']>[0],
    params?: Parameters<SourceRouter['attempts']>[1]
  ) {
    this.router.setMode(this.settings.get().dataSourceMode)
    return this.router.attempts(kind, params)
  }
}

export function mapServer(raw: unknown): ServerInfo {
  const record = isRecord(raw) ? raw : {}
  const info = isRecord(record.info) ? record.info : {}
  const map = isRecord(info.map) ? info.map : {}
  // 「clients 字段缺失」与「clients 是空数组」必须区分开：
  //   缺失 → 数据源没给出该服玩家列表，无法证明为空（clientsReported = false）；
  //   空数组 → 数据源报告了，且确实没人（clientsReported = true）。
  // 旧写法把两者都变成空数组，覆盖度信息在映射层就丢了。
  // 实测注记（2026-12-11）：当前 master 的 1433 台服务器全部带 clients 字段，
  // 所以线上该字段恒为 true；这层判别是为缺字段的数据源预留的。
  const rawClients = info.clients
  const clientsReported = Array.isArray(rawClients)
  const clients: ServerClient[] = clientsReported ? rawClients.map(mapServerClient) : []
  const addresses = Array.isArray(record.addresses)
    ? record.addresses.map((address) => stripTwProtocol(String(address)))
    : []

  return {
    address: addresses[0] ?? '',
    addresses,
    name: String(info.name ?? ''),
    location: String(record.location ?? ''),
    gameType: String(info.game_type ?? ''),
    clientScoreKind: mapClientScoreKind(info.client_score_kind),
    version: String(info.version ?? ''),
    map: String(map.name ?? ''),
    mapSha256: String(map.sha256 ?? ''),
    maxPlayers: toNumber(info.max_players),
    maxClients: toNumber(info.max_clients),
    passworded: Boolean(info.passworded),
    requiresLogin: Boolean(info.requires_login),
    playerCount: clients.filter((client) => client.isPlayer).length,
    clients,
    clientsReported
  }
}

export function mapServerClient(raw: unknown): ServerClient {
  const record = isRecord(raw) ? raw : {}
  const skin = isRecord(record.skin)
    ? {
        name: String(record.skin.name ?? ''),
        colorBody: optionalNumber(record.skin.color_body),
        colorFeet: optionalNumber(record.skin.color_feet)
      }
    : null

  return {
    name: String(record.name ?? ''),
    clan: String(record.clan ?? ''),
    country: toNumber(record.country, -1),
    score: toNumber(record.score),
    isPlayer: Boolean(record.is_player),
    afk: Boolean(record.afk),
    team: toNumber(record.team, -1),
    skin
  }
}

export function mapPlayerSummary(raw: unknown, fallbackName = ''): PlayerSummary {
  const record = isRecord(raw) ? raw : {}
  const points = isRecord(record.points) ? record.points : {}
  const teamRank = isRecord(record.team_rank) ? record.team_rank : {}
  const personalRank = isRecord(record.rank) ? record.rank : {}

  return {
    name: String(record.player ?? record.name ?? fallbackName),
    points: toNumber(points.points),
    rank: nullableNumber(points.rank),
    teamPoints: toNumber(teamRank.points),
    teamRank: nullableNumber(teamRank.rank),
    personalPoints: toNumber(personalRank.points),
    personalRank: nullableNumber(personalRank.rank)
  }
}

export function normalizePlayerSearchResponse(
  data: unknown,
  fallbackQuery: string
): Pick<PlayerSearchResult, 'player' | 'top10'> {
  let player: PlayerSummary | null = null
  let top10: PlayerSummary[] = []

  if (Array.isArray(data)) {
    top10 = data.filter(isRecord).map(mapPlayerSearchEntry)
  } else if (isRecord(data)) {
    if (Array.isArray(data.top10)) {
      top10 = data.top10.filter(isRecord).map(mapPlayerSearchEntry)
    } else {
      const entries = extractPlayerSearchRecords(data)
      if (entries.length) {
        top10 = entries.filter(isRecord).map(mapPlayerSearchEntry)
      }
    }

    if (isRecord(data.player)) {
      player = mapPlayerSummary(data.player)
    } else if (typeof data.player === 'string') {
      player = mapPlayerSummary(data, fallbackQuery)
    } else if (data.player === null && (data.points || data.rank || data.team_rank)) {
      player = mapPlayerSummary(data, fallbackQuery)
    }
  }

  const exact =
    player ??
    top10.find((entry) => entry.name.toLocaleLowerCase() === fallbackQuery.trim().toLocaleLowerCase()) ??
    null
  const normalizedTop10 = exact
    ? [exact, ...top10.filter((entry) => entry.name !== exact.name)].slice(0, 10)
    : top10.slice(0, 10)

  return {
    player: exact,
    top10: normalizedTop10
  }
}

export function mapPlayerDetail(
  raw: unknown,
  fallbackName: string,
  source: PlayerDetail['source'],
  fetchedAt = new Date().toISOString()
): PlayerDetail {
  const envelope =
    isRecord(raw) && isRecord(raw.player)
      ? (raw as { player: Record<string, unknown>; skin?: unknown })
      : null
  const record = envelope ? envelope.player : isRecord(raw) ? raw : {}
  const types = isRecord(record.types) ? record.types : {}
  const mapProgress: PlayerMapProgress[] = []
  const typeProgress: PlayerMapTypeProgress[] = []

  for (const [type, typeValue] of Object.entries(types)) {
    if (!isRecord(typeValue) || !isRecord(typeValue.maps)) {
      continue
    }
    const typePointsMeta = isRecord(typeValue.points) ? typeValue.points : {}

    let typeFinishes = 0
    let typeCompleted = 0
    let typeTotal = 0
    let fallbackPointsEarned = 0
    let fallbackPointsTotal = 0
    for (const [name, mapValue] of Object.entries(typeValue.maps)) {
      const map = isRecord(mapValue) ? mapValue : {}
      const mapFinishes = toNumber(map.finishes)
      const mapPoints = toNumber(map.points)
      typeTotal += 1
      typeFinishes += mapFinishes
      fallbackPointsTotal += mapPoints
      if (mapFinishes > 0) {
        typeCompleted += 1
        fallbackPointsEarned += mapPoints
      }
      mapProgress.push({
        name,
        type,
        finishes: mapFinishes,
        points: mapPoints,
        rank: nullableNumber(map.rank),
        teamRank: nullableNumber(map.team_rank),
        firstFinish: nullableNumber(map.first_finish),
        bestTime: nullableNumber(map.time)
      })
    }
    if (typeTotal > 0) {
      const officialPoints = nullableNumber(typePointsMeta.points)
      const officialTotal = nullableNumber(typePointsMeta.total)
      typeProgress.push({
        type,
        finishes: typeFinishes,
        completed: typeCompleted,
        total: typeTotal,
        // 优先官方聚合值；缺失则回退到本地累加（已/满分拆分）
        pointsEarned: officialPoints ?? fallbackPointsEarned,
        pointsTotal: officialTotal ?? fallbackPointsTotal,
        rank: nullableNumber(typePointsMeta.rank)
      })
    }
  }

  const mapByName = new Map<string, PlayerMapProgress>()
  for (const progress of mapProgress) {
    const existing = mapByName.get(progress.name)
    if (!existing || progress.finishes > existing.finishes) {
      mapByName.set(progress.name, progress)
    }
  }

  return {
    name: String(record.player ?? record.name ?? fallbackName),
    points: mapRankValue(record.points),
    teamRank: mapRankValue(record.team_rank),
    personalRank: mapRankValue(record.rank),
    weekly: mapRankValue(record.points_last_week),
    monthly: mapRankValue(record.points_last_month),
    yearly: mapRankValue(record.points_last_year),
    favoriteServer: {
      server: isRecord(record.favorite_server) ? String(record.favorite_server.server ?? '') : ''
    },
    favoritePartners: Array.isArray(record.favorite_partners)
      ? record.favorite_partners.filter(isRecord).map((partner) => ({
          name: String(partner.name ?? ''),
          finishes: toNumber(partner.finishes)
        }))
      : [],
    lastFinishes: Array.isArray(record.last_finishes)
      ? record.last_finishes.filter(isRecord).map(mapFinishRecord)
      : [],
    activity: Array.isArray(record.activity)
      ? record.activity.filter(isRecord).map(mapActivityDay)
      : [],
    hoursPlayedPast365Days: toNumber(record.hours_played_past_365_days),
    mapProgress: [...mapByName.values()],
    typeProgress,
    skin: normalizeSkin(envelope?.skin ?? record.skin),
    fetchedAt,
    source
  }
}

export function extractSkin(value: unknown): PlayerDetail['skin'] {
  const source = isRecord(value) && 'skin' in value ? value.skin : value
  return normalizeSkin(source)
}

function normalizeSkin(value: unknown): PlayerDetail['skin'] {
  if (typeof value === 'string') {
    const name = value.trim()
    return name ? { name } : null
  }
  if (!isRecord(value)) {
    return null
  }
  const name = String(value.n ?? value.name ?? '').trim()
  const colorBody = optionalNumber(value.b ?? value.color_body)
  const colorFeet = optionalNumber(value.f ?? value.color_feet)
  if (!name && colorBody === undefined && colorFeet === undefined) {
    return null
  }
  return { name, colorBody, colorFeet }
}

export function mapMapSummary(raw: unknown): MapSummary {
  const record = isRecord(raw) ? raw : {}
  return {
    name: String(record.name ?? record.map ?? ''),
    type: String(record.type ?? record.server ?? ''),
    points: toNumber(record.points),
    difficulty: toNumber(record.difficulty ?? record.stars),
    mapper: String(record.mapper ?? ''),
    release: nullableNumber(record.release),
    width: toNumber(record.width),
    height: toNumber(record.height),
    tiles: Array.isArray(record.tiles) ? record.tiles.map(String) : [],
    thumbnail: String(record.thumbnail ?? '')
  }
}

export function mapMapDetail(raw: unknown, fallbackName: string): MapDetail {
  const record = isRecord(raw) ? raw : {}
  return {
    ...mapMapSummary({ ...record, name: record.name ?? fallbackName }),
    medianTime: toNumber(record.average_time ?? record.median_time),
    firstFinish: toNumber(record.first_finish),
    lastFinish: toNumber(record.last_finish),
    finishes: toNumber(record.finishes),
    finishers: toNumber(record.finishers),
    biggestTeam: toNumber(record.biggest_team),
    ranks: Array.isArray(record.ranks) ? record.ranks.filter(isRecord).map(mapMapRank) : [],
    teamRanks: Array.isArray(record.team_ranks)
      ? record.team_ranks.filter(isRecord).map((rank) => ({
          rank: toNumber(rank.rank),
          players: Array.isArray(rank.players) ? rank.players.map(String) : [],
          time: toNumber(rank.time),
          timestamp: toNumber(rank.timestamp),
          country: String(rank.country ?? '')
        }))
      : [],
    maxFinishes: Array.isArray(record.max_finishes)
      ? record.max_finishes.filter(isRecord).map((entry) => ({
          rank: toNumber(entry.rank),
          player: String(entry.player ?? ''),
          num: toNumber(entry.num),
          time: toNumber(entry.time)
        }))
      : []
  }
}

export function parseRankHtml(html: string): {
  ranks: Record<RankQuery['type'], RankEntry[]>
  totalPoints: number
  updatedAt: string
} {
  const $ = cheerio.load(html)
  const ranks: Record<RankQuery['type'], RankEntry[]> = {
    points: [],
    team: [],
    rank: [],
    yearly: [],
    monthly: [],
    weekly: []
  }
  let totalPoints = 0

  $('div.block2.ladder').each((_, ladderElement) => {
    const heading = $(ladderElement).find('h3').first().text().trim()
    const type = rankTypeFromHeading(heading, ranks)
    if (!type) {
      return
    }

    if (type === 'points') {
      const totalMatch = heading.match(/\((\d+)\s+total\)/i)
      totalPoints = totalMatch ? Number(totalMatch[1]) : 0
    }

    $(ladderElement)
      .find('tr')
      .each((__, row) => {
        const rankText = $(row).find('td.rankglobal').first().text().trim()
        const pointsText = $(row).find('td.points').first().text().trim()
        const name = $(row).find('td a').first().text().trim()
        if (!name || !rankText) {
          return
        }

        ranks[type].push({
          rank: Number.parseInt(rankText, 10) || 0,
          points: Number.parseInt(pointsText, 10) || 0,
          name,
          region: $(row).find('td.flag img').first().attr('alt') ?? 'UNK'
        })
      })
  })

  const updatedAt = $('p.toggle span[data-type="date"]').first().attr('data-date') ?? ''
  return { ranks, totalPoints, updatedAt }
}

export function mapLatestFinish(raw: unknown): LatestFinish {
  const record = isRecord(raw) ? raw : {}
  return {
    timestamp: toNumber(record.timestamp),
    map: String(record.map ?? ''),
    name: String(record.name ?? ''),
    visibleName: String(record.visible_name ?? record.name ?? ''),
    time: formatFinishTime(toNumber(record.time)),
    server: String(record.server ?? '')
  }
}

export function formatFinishTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return ''
  }

  const hundredths = Math.round(seconds * 100)
  const remainder = hundredths % 100
  const totalSeconds = Math.floor(hundredths / 100)
  const second = totalSeconds % 60
  const minute = Math.floor(totalSeconds / 60) % 60
  const hour = Math.floor(totalSeconds / 3600)
  const prefix = hour > 0 ? `${String(hour).padStart(2, '0')}:` : ''
  return `${prefix}${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.${String(remainder).padStart(2, '0')}`
}

function mapFinishRecord(raw: Record<string, unknown>): FinishRecord {
  return {
    timestamp: toNumber(raw.timestamp),
    map: String(raw.map ?? ''),
    time: toNumber(raw.time),
    country: String(raw.country ?? ''),
    type: String(raw.type ?? '')
  }
}

function mapActivityDay(raw: Record<string, unknown>): ActivityDay {
  return {
    date: String(raw.date ?? ''),
    hoursPlayed: toNumber(raw.hours_played)
  }
}

function mapRankValue(raw: unknown): RankValue {
  const record = isRecord(raw) ? raw : {}
  return {
    rank: nullableNumber(record.rank),
    points: toNumber(record.points),
    total: optionalNumber(record.total)
  }
}

function mapMapRank(raw: Record<string, unknown>): MapDetail['ranks'][number] {
  return {
    rank: toNumber(raw.rank),
    player: String(raw.player ?? ''),
    time: toNumber(raw.time),
    timestamp: toNumber(raw.timestamp),
    country: String(raw.country ?? '')
  }
}

function extractServerRecords(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data
  }
  if (isRecord(data) && Array.isArray(data.servers)) {
    return data.servers
  }
  return []
}

function extractPlayerSearchRecords(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data
  }
  if (isRecord(data) && Array.isArray(data.players)) {
    return data.players
  }
  if (isRecord(data) && Array.isArray(data.result)) {
    return data.result
  }
  return []
}

function extractRecords(data: unknown, keys: string[]): unknown[] {
  if (Array.isArray(data)) {
    return data
  }
  if (isRecord(data)) {
    for (const key of keys) {
      if (Array.isArray(data[key])) {
        return data[key]
      }
    }
  }
  return []
}

function mapPlayerSearchEntry(raw: unknown): PlayerSummary {
  const record = isRecord(raw) ? raw : {}
  return {
    name: String(record.name ?? record.player ?? ''),
    points: toNumber(record.points),
    rank: nullableNumber(record.rank),
    teamPoints: toNumber(record.team_points),
    teamRank: nullableNumber(record.team_rank),
    personalPoints: toNumber(record.personal_points),
    personalRank: nullableNumber(record.personal_rank)
  }
}

function matchesServerQuery(server: ServerInfo, query: ServerQuery): boolean {
  const search = query.search?.trim().toLocaleLowerCase()
  if (search && !`${server.name} ${server.map} ${server.gameType}`.toLocaleLowerCase().includes(search)) {
    return false
  }
  if (query.location && server.location !== query.location) {
    return false
  }
  if (query.gameType && server.gameType !== query.gameType) {
    return false
  }
  if (query.map && server.map.toLocaleLowerCase() !== query.map.toLocaleLowerCase()) {
    return false
  }
  if (query.onlineOnly && server.playerCount <= 0) {
    return false
  }
  return true
}

/**
 * 服务器列表排序。默认按人数降序 —— master 返回的顺序与热度无关，
 * 直接切片会只露出前若干台冷门服务器，导致热门/中国服务器「消失」。
 * 'ping' 需要客户端实测延迟，后端无此数据，退化为人数排序。
 */
function sortServers(servers: ServerInfo[], sort: ServerSort): ServerInfo[] {
  const copy = [...servers]
  if (sort === 'name') {
    return copy.sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
  }
  if (sort === 'location') {
    return copy.sort((a, b) => a.location.localeCompare(b.location) || b.playerCount - a.playerCount)
  }
  return copy.sort((a, b) => b.playerCount - a.playerCount || a.name.localeCompare(b.name))
}

function matchesMapQuery(map: MapSummary, query: MapQuery): boolean {
  if (query.search) {
    const search = query.search.toLocaleLowerCase()
    if (!`${map.name} ${map.mapper}`.toLocaleLowerCase().includes(search)) {
      return false
    }
  }
  if (query.type && map.type.toLocaleLowerCase() !== query.type.toLocaleLowerCase()) {
    return false
  }
  if (query.difficulty !== undefined && map.difficulty !== query.difficulty) {
    return false
  }
  if (query.mapper && map.mapper.toLocaleLowerCase() !== query.mapper.toLocaleLowerCase()) {
    return false
  }
  return true
}

function rankTypeFromHeading(
  heading: string,
  ranks: Record<RankQuery['type'], RankEntry[]>
): RankQuery['type'] | null {
  if (/^Points \(\d+ total\)/i.test(heading)) return 'points'
  if (heading === 'Team Rank') return 'team'
  if (heading === 'Rank') return 'rank'
  if (heading === 'Points (past 365 days)') return 'yearly'
  if (heading === 'Points (past 30 days)') return 'monthly'
  if (heading === 'Points (past 7 days)') return 'weekly'
  return Object.keys(ranks).includes(heading) ? (heading as RankQuery['type']) : null
}

function stripTwProtocol(address: string): string {
  return address.replace(/^tw-[^+]*\+udp:\/\//i, '')
}

function mapClientScoreKind(value: unknown): 'points' | 'time' | 'unknown' {
  return value === 'points' || value === 'time' ? value : 'unknown'
}