import type {
  LatestFinish,
  PlayerDetail,
  PlayerPoints,
  PresenceSnapshot,
  ServerInfo,
  ServerQuery,
  ServerQueryResult,
  SyncProgress
} from '@shared/contracts'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import i18n from '@/i18n'
import { useAppStore, type LoadStatus } from '@/stores/app'
import { isCacheStale, readCache, writeCache } from '@/utils/cache'
import {
  isLatestFinishList,
  isPlayerDetail,
  isPresenceSnapshot,
  isServerQueryResult
} from '@/utils/cache-guards'

/** 单批请求上限，后端 IPC 最多接受 50 个名字，这里留出余量。 */
const PLAYER_POINTS_BATCH_SIZE = 20

/** 单批 ping 探测上限（后端上限 1500，这里分批下发）。 */
const SERVER_PING_BATCH_SIZE = 500

/** ping 结果在前端的复用时长，与后端缓存保持一致。 */
const SERVER_PING_TTL_MS = 30_000

/**
 * 玩家总积分在前端的复用时长。
 *
 * 之前是「命中即永久跳过」，一旦写入就再也不会刷新——玩家涨分后界面永远
 * 停在旧值，手动刷新也无效。这里给一个 TTL，过期后允许重新请求。
 */
const PLAYER_POINTS_TTL_MS = 5 * 60_000

function pointsKey(name: string): string {
  return name.trim().toLowerCase()
}

export const useDataStore = defineStore('data', () => {
  const app = useAppStore()
  const cachedServers = readCache<ServerQueryResult>('servers', isServerQueryResult)
  const cachedPresence = readCache<PresenceSnapshot>('presence', isPresenceSnapshot)
  const cachedLatest = readCache<LatestFinish[]>('latest', isLatestFinishList)

  const servers = ref<ServerInfo[]>(cachedServers?.servers ?? [])
  const serverTotal = ref(cachedServers?.total ?? 0)
  const serverStatus = ref<LoadStatus>(cachedServers ? 'offline' : 'idle')
  const serverError = ref('')
  const selectedServer = ref<ServerInfo | null>(null)

  // isPresenceSnapshot 现在要求 complete 必须是 boolean，缺字段的旧缓存会被
  // 直接丢弃，所以这里拿到的 cachedPresence 一定已经是完整形状，无需再 normalize。
  const presence = ref<PresenceSnapshot | null>(cachedPresence)
  const presenceStatus = ref<LoadStatus>(cachedPresence ? 'offline' : 'idle')
  const presenceError = ref('')

  const latestFinishes = ref<LatestFinish[]>(cachedLatest ?? [])
  const latestStatus = ref<LoadStatus>(cachedLatest ? 'offline' : 'idle')
  const latestError = ref('')

  const identityProfile = ref<PlayerDetail | null>(null)
  const identityProfileStatus = ref<LoadStatus>('idle')
  const identityProfileError = ref('')

  // 统一的 DDNet 总积分缓存：OnlinePage / 身份概览 / 玩家详情共用，
  // 避免同一玩家在多处重复请求。
  const playerPoints = ref<Map<string, PlayerPoints>>(new Map())
  const pendingPoints = new Set<string>()
  /** 每个名字最近一次写入积分的时刻，用于 TTL 判定。 */
  const playerPointsFetchedAt = new Map<string, number>()

  // 服务器 UDP 延迟缓存（仅服务器页使用），按 `host:port` 缓存探测结果。
  const serverPings = ref<Map<string, number | null>>(new Map())
  const pendingPings = new Set<string>()
  let pingsFetchedAt = 0

  const onlineWatched = computed(() => {
    return presence.value?.watched.filter((item) => item.state === 'online') ?? []
  })

  // 请求序号：同一资源可能有多个并发请求（例如页面挂载 + 手动刷新），
  // 只有最新一次请求允许写入 state，避免慢响应覆盖新响应。
  let serversRequestId = 0
  let presenceRequestId = 0
  let latestRequestId = 0
  let identityProfileRequestId = 0

  async function fetchServers(query: ServerQuery = {}, force = false): Promise<void> {
    const ticket = ++serversRequestId
    serverStatus.value = 'loading'
    serverError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      if (ticket === serversRequestId) {
        serverStatus.value = servers.value.length > 0 ? 'offline' : 'error'
        serverError.value = i18n.global.t('state.bridgeNotReady')
      }
      return
    }
    try {
      const result = await unwrapResult(
        api.data.getServers({ ...query, force: force || undefined })
      )
      if (ticket !== serversRequestId) {
        return
      }
      servers.value = result.servers
      serverTotal.value = result.total
      serverStatus.value = result.source === 'cache' ? 'offline' : 'ready'
      writeCache('servers', result)
      if (selectedServer.value) {
        selectedServer.value =
          result.servers.find((server) => server.address === selectedServer.value?.address) ?? null
      }
    } catch (cause) {
      if (ticket !== serversRequestId) {
        return
      }
      serverError.value = getErrorMessage(cause)
      serverStatus.value = servers.value.length > 0 ? 'offline' : 'error'
    }
  }

  async function fetchPresence(refresh = false): Promise<void> {
    const ticket = ++presenceRequestId
    presenceStatus.value = 'loading'
    presenceError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      if (ticket === presenceRequestId) {
        presenceStatus.value = presence.value ? 'offline' : 'error'
        presenceError.value = i18n.global.t('state.bridgeNotReady')
      }
      return
    }
    try {
      const result = await unwrapResult(
        refresh ? api.presence.refresh() : api.presence.snapshot()
      )
      if (ticket !== presenceRequestId) {
        return
      }
      presence.value = result
      presenceStatus.value = result.source === 'cache' ? 'offline' : 'ready'
      writeCache('presence', result)
    } catch (cause) {
      if (ticket !== presenceRequestId) {
        return
      }
      presenceError.value = getErrorMessage(cause)
      presenceStatus.value = presence.value ? 'offline' : 'error'
    }
  }

  function applyPresenceSnapshot(snapshot: PresenceSnapshot): void {
    // 推送的快照比任何在途请求都新：让在途请求作废，避免它回来覆盖推送。
    presenceRequestId += 1
    presence.value = snapshot
    presenceStatus.value = snapshot.source === 'cache' ? 'offline' : 'ready'
    presenceError.value = ''
    writeCache('presence', snapshot)
  }

  async function fetchLatest(force = false): Promise<void> {
    const ticket = ++latestRequestId
    latestStatus.value = 'loading'
    latestError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      if (ticket === latestRequestId) {
        latestStatus.value = latestFinishes.value.length > 0 ? 'offline' : 'error'
        latestError.value = i18n.global.t('state.bridgeNotReady')
      }
      return
    }
    try {
      const result = await unwrapResult(api.data.getLatest(force))
      if (ticket !== latestRequestId) {
        return
      }
      latestFinishes.value = result
      latestStatus.value = 'ready'
      writeCache('latest', result)
    } catch (cause) {
      if (ticket !== latestRequestId) {
        return
      }
      latestError.value = getErrorMessage(cause)
      latestStatus.value = latestFinishes.value.length > 0 ? 'offline' : 'error'
    }
  }

  async function refreshOverview(force = false): Promise<void> {
    await Promise.all([fetchServers({}, force), fetchPresence(force), fetchLatest(force)])
  }

  async function loadIdentityProfile(force = false): Promise<void> {
    // 身份名可能在请求在途时被改掉（设置页改玩家名 / 引导完成），
    // 这里同样用序号保护：只有最新一次请求可以写入 state。
    const ticket = ++identityProfileRequestId
    const name = app.identityName.trim()
    if (!name) {
      identityProfile.value = null
      identityProfileStatus.value = 'idle'
      identityProfileError.value = ''
      return
    }

    const cacheKey = `identity-profile:${name.toLocaleLowerCase()}`
    const cached = readCache<PlayerDetail>(cacheKey, isPlayerDetail)
    if (cached) {
      identityProfile.value = cached
    }

    const ttlMs = (app.settings?.playerRefreshSeconds ?? 300) * 1000
    if (!force && cached && !isCacheStale(cacheKey, ttlMs, isPlayerDetail)) {
      identityProfileStatus.value = 'ready'
      identityProfileError.value = ''
      return
    }

    identityProfileStatus.value = identityProfile.value ? 'ready' : 'loading'
    identityProfileError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      if (ticket !== identityProfileRequestId) {
        return
      }
      identityProfileStatus.value = identityProfile.value ? 'offline' : 'error'
      identityProfileError.value = i18n.global.t('state.bridgeNotReady')
      return
    }
    try {
      const result = await unwrapResult(api.data.getPlayer(name, force))
      if (ticket !== identityProfileRequestId) {
        return
      }
      identityProfile.value = result
      identityProfileStatus.value = 'ready'
      writeCache(cacheKey, result)
      applyPlayerDetailPoints(result)
    } catch (cause) {
      if (ticket !== identityProfileRequestId) {
        return
      }
      identityProfileError.value = getErrorMessage(cause)
      identityProfileStatus.value = identityProfile.value ? 'offline' : 'error'
    }
  }

  function playerPointsFor(name: string | null | undefined): PlayerPoints | undefined {
    if (!name) {
      return undefined
    }
    return playerPoints.value.get(pointsKey(name))
  }

  /** 判断某个名字的积分缓存是否已过期（未记录时间视为已过期）。 */
  function isPlayerPointsStale(key: string): boolean {
    const fetchedAt = playerPointsFetchedAt.get(key)
    if (fetchedAt === undefined) {
      return true
    }
    return Date.now() - fetchedAt >= PLAYER_POINTS_TTL_MS
  }

  /** 把玩家详情中的总积分写入共享缓存，供其它页面复用。 */
  function applyPlayerDetailPoints(detail: PlayerDetail): void {
    if (!detail.name) {
      return
    }
    const key = pointsKey(detail.name)
    const next = new Map(playerPoints.value)
    next.set(key, {
      name: detail.name,
      points: detail.points.points,
      rank: detail.points.rank,
      fetchedAt: detail.fetchedAt,
      source: detail.source
    })
    playerPoints.value = next
    playerPointsFetchedAt.set(key, Date.now())
  }

  /**
   * 清空玩家积分缓存，使下一次读取重新请求。
   * 顶栏「刷新」在 online 页会调用它，否则 TTL 未到期时刷新看不到任何变化。
   */
  function resetPlayerPoints(): void {
    playerPoints.value = new Map()
    playerPointsFetchedAt.clear()
    pendingPoints.clear()
  }

  /**
   * 批量加载玩家 DDNet 总积分。分批（每批 ≤20）、跳过仍然新鲜的缓存，
   * 失败时静默降级（不写入占位，留待下次重试）。
   */
  async function loadPlayerPoints(names: string[]): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    const missing: string[] = []
    const seen = new Set<string>()
    for (const raw of names) {
      const name = raw.trim()
      if (!name) {
        continue
      }
      const key = pointsKey(name)
      // 命中但已过期 → 允许重新请求；命中且新鲜 → 跳过。
      if (seen.has(key) || pendingPoints.has(key)) {
        continue
      }
      if (playerPoints.value.has(key) && !isPlayerPointsStale(key)) {
        continue
      }
      seen.add(key)
      missing.push(name)
    }
    if (missing.length === 0) {
      return
    }

    for (let offset = 0; offset < missing.length; offset += PLAYER_POINTS_BATCH_SIZE) {
      const batch = missing.slice(offset, offset + PLAYER_POINTS_BATCH_SIZE)
      for (const name of batch) {
        pendingPoints.add(pointsKey(name))
      }
      try {
        const result = await unwrapResult(api.data.getPlayerPoints(batch))
        if (result.length > 0) {
          const next = new Map(playerPoints.value)
          const now = Date.now()
          for (const entry of result) {
            const key = pointsKey(entry.name)
            next.set(key, entry)
            playerPointsFetchedAt.set(key, now)
          }
          playerPoints.value = next
        }
      } catch {
        // 静默降级：保留已有缓存，未命中的名字下次再试。
      } finally {
        for (const name of batch) {
          pendingPoints.delete(pointsKey(name))
        }
      }
    }
  }

  function pingFor(address: string): number | null | undefined {
    return serverPings.value.get(address)
  }

  /** 清空延迟缓存，使下一次探测重新发包（手动刷新时使用）。 */
  function resetServerPings(): void {
    serverPings.value = new Map()
    pingsFetchedAt = 0
  }

  /**
   * 批量探测服务器 UDP 延迟。结果按地址缓存（TTL 与后端一致），
   * 失败时静默降级 —— 探测不可用不影响服务器列表本身。
   */
  async function loadServerPings(addresses: string[]): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    const fresh = Date.now() - pingsFetchedAt < SERVER_PING_TTL_MS
    const missing: string[] = []
    const seen = new Set<string>()
    for (const raw of addresses) {
      const address = raw.trim()
      if (!address || seen.has(address) || pendingPings.has(address)) {
        continue
      }
      seen.add(address)
      if (fresh && serverPings.value.has(address)) {
        continue
      }
      missing.push(address)
    }
    if (missing.length === 0) {
      return
    }

    for (let offset = 0; offset < missing.length; offset += SERVER_PING_BATCH_SIZE) {
      const batch = missing.slice(offset, offset + SERVER_PING_BATCH_SIZE)
      for (const address of batch) {
        pendingPings.add(address)
      }
      try {
        const result = await unwrapResult(api.data.pingServers(batch))
        if (result.length > 0) {
          const next = new Map(serverPings.value)
          for (const entry of result) {
            next.set(entry.address, entry.ping)
          }
          serverPings.value = next
          pingsFetchedAt = Date.now()
        }
      } catch {
        // 静默降级：保留已有结果，未命中的地址下次再试。
      } finally {
        for (const address of batch) {
          pendingPings.delete(address)
        }
      }
    }
  }

  async function joinServer(
    server: ServerInfo,
    preferred?: 'ddnet' | 'steam' | 'auto'
  ): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    const resolvedPreferred = preferred ?? app.settings?.joinPreferred ?? 'auto'
    await unwrapResult(
      api.app.joinServer({
        addresses: server.addresses.length > 0 ? server.addresses : [server.address],
        preferred: resolvedPreferred
      })
    )
    app.addLog('info', i18n.global.t('log.joinedServer', { name: server.name }))
  }

  /**
   * 按地址直接加入服务器。
   *
   * 与 `joinServer` 的区别：详情页只拿得到一个 `PresenceMatch.serverAddress`，
   * 没有完整的 `ServerInfo`（该服可能根本不在当前服务器列表里）。
   */
  async function joinServerAddress(
    address: string,
    preferred?: 'ddnet' | 'steam' | 'auto'
  ): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    const resolvedPreferred = preferred ?? app.settings?.joinPreferred ?? 'auto'
    await unwrapResult(
      api.app.joinServer({
        addresses: [address],
        preferred: resolvedPreferred
      })
    )
    app.addLog('info', i18n.global.t('log.joinedServer', { name: address }))
  }

  function getSyncProgress(task: SyncProgress['task']): SyncProgress | null {
    return app.syncState[task]
  }

  return {
    servers,
    serverTotal,
    serverStatus,
    serverError,
    selectedServer,
    presence,
    presenceStatus,
    presenceError,
    latestFinishes,
    latestStatus,
    latestError,
    identityProfile,
    identityProfileStatus,
    identityProfileError,
    playerPoints,
    serverPings,
    onlineWatched,
    fetchServers,
    fetchPresence,
    applyPresenceSnapshot,
    fetchLatest,
    refreshOverview,
    loadIdentityProfile,
    playerPointsFor,
    loadPlayerPoints,
    resetPlayerPoints,
    applyPlayerDetailPoints,
    pingFor,
    loadServerPings,
    resetServerPings,
    joinServer,
    joinServerAddress,
    getSyncProgress
  }
})
