/**
 * 改名启发式：在「关注玩家从所有服务器消失」时，判断他是不是只是改了名字。
 *
 * 从 Presence.ts 抽出的职责（原 :1141-1253 的 detectRename + hasStrongRenameSignal +
 * sameSkin + isBlacklisted，以及 :970-1023 的别名缓存策略）。
 *
 * 为什么值得单独一层：这套判定是产品里最容易产生误报的地方，
 * 「空 clan + score -1 + team 0 + 无皮肤」的弱指纹在路人之间极易碰撞。
 * 判定规则必须能被单测直接钉住，而不是藏在 1200 行的服务类里。
 *
 * 纯函数优先：`detectRename` / `hasStrongRenameSignal` / `sameSkin` / `isBlacklisted`
 * 都不持有状态；只有 `RenameDetector` 持有「别名缓存」，它表达的是跨轮次的记忆。
 */
import type {
  PresenceMatch,
  RenameBlacklistEntry,
  ServerClient,
  ServerInfo,
  WatchPlayer
} from '@shared/contracts'

/** 玩家索引核对函数：传入候选名，返回该名字是否存在于玩家索引中。 */
export type PlayerIndexLookup = (name: string) => boolean

/** 上一轮命中后暂存的别名（改名后的新身份 + 他当时所在的服务器）。 */
export interface RenameAlias {
  name: string
  clan: string
  serverAddress: string
}

/** 一次改名判定的结果。 */
export interface RenameCandidate {
  /** 命中改名时的新 match。 */
  match: PresenceMatch
  /** 旧名 → 新名。 */
  from: string
  to: string
}

/** 解析一次观测的产出：matches 是本轮命中，rename 是附带识别出的改名。 */
export interface ResolveResult {
  matches: PresenceMatch[]
  rename: { from: string; to: string } | null
}

/** 按名字建立客户端索引，避免每次匹配都全量扫描 servers（1.4k 台 × 数十客户端）。 */
export interface IndexedClient {
  server: ServerInfo
  client: ServerClient
  clanKey: string
}

export type ClientMatchIndex = Map<string, IndexedClient[]>

export function buildClientIndex(servers: ServerInfo[]): ClientMatchIndex {
  const index: ClientMatchIndex = new Map()

  for (const server of servers) {
    for (const client of server.clients) {
      const key = client.name.toLowerCase()
      const entry: IndexedClient = {
        server,
        client,
        clanKey: client.clan.trim().toLowerCase()
      }
      const bucket = index.get(key)
      if (bucket) {
        bucket.push(entry)
      } else {
        index.set(key, [entry])
      }
    }
  }

  return index
}

export function findMatches(
  player: WatchPlayer,
  servers: ServerInfo[],
  index: ClientMatchIndex = buildClientIndex(servers)
): PresenceMatch[] {
  return matchClients(player.name, player.clan, index)
}

export function matchClients(
  name: string,
  clan: string,
  index: ClientMatchIndex
): PresenceMatch[] {
  const candidates = index.get(name.toLowerCase())
  if (!candidates) {
    return []
  }

  const expectedClan = clan.trim().toLowerCase()
  const matches: PresenceMatch[] = []

  for (const { server, client, clanKey } of candidates) {
    if (expectedClan && clanKey !== expectedClan) {
      continue
    }
    matches.push(toMatch(server, client))
  }

  return matches
}

export function toMatch(server: ServerInfo, client: ServerClient): PresenceMatch {
  return {
    name: client.name,
    clan: client.clan,
    serverAddress: server.address,
    serverName: server.name,
    serverLocation: server.location,
    map: server.map,
    gameType: server.gameType,
    score: client.score,
    team: client.team,
    afk: client.afk,
    skin: client.skin
  }
}

/**
 * 判定改名：在「上一轮所在的那台服务器」上找一个指纹一致的唯一候选。
 *
 * 排除条件（任一命中即跳过）：
 *   - 候选名与旧名相同，或候选名本身就在关注列表里（那是另一个被关注的人）；
 *   - 命中改名黑名单；
 *   - clan 不一致；
 *   - score / team 不一致；
 *   - 皮肤不一致；
 *   - 没有任何「强信号」（见 hasStrongRenameSignal）。
 * 候选超过 1 个 → 放弃（宁可漏判，不可误判）。
 */
export function detectRename(
  previous: PresenceMatch,
  servers: ServerInfo[],
  watchedNames: Set<string>,
  blacklist: RenameBlacklistEntry[],
  playerIndexLookup: PlayerIndexLookup | null = null
): PresenceMatch | null {
  const server = servers.find((entry) => entry.address === previous.serverAddress)
  if (!server) {
    return null
  }

  const previousName = previous.name.trim().toLowerCase()
  const previousClan = previous.clan.trim().toLowerCase()
  const candidates: PresenceMatch[] = []

  for (const client of server.clients) {
    const name = client.name.trim().toLowerCase()
    if (name === previousName || watchedNames.has(name)) {
      continue
    }
    if (isBlacklisted(client.name, client.clan, blacklist)) {
      continue
    }
    if (client.clan.trim().toLowerCase() !== previousClan) {
      continue
    }
    if (client.score !== previous.score || client.team !== previous.team) {
      continue
    }
    if (!sameSkin(previous.skin, client.skin)) {
      continue
    }
    if (!hasStrongRenameSignal(previous, client)) {
      continue
    }
    candidates.push(toMatch(server, client))
    if (candidates.length > 1) {
      return null
    }
  }

  const candidate = candidates[0] ?? null
  if (!candidate) {
    return null
  }
  // 玩家索引佐证：索引可用时，候选名必须确实存在于官方玩家索引中，进一步排除路人碰撞。
  if (playerIndexLookup && !playerIndexLookup(candidate.name)) {
    return null
  }
  return candidate
}

/**
 * DDNet servers.json 对不在游戏中的客户端使用 score = -1 作为哨兵值，
 * 且大量玩家 clan 为空、皮肤为空，导致「空 clan + score -1 + team 0 + 无皮肤」
 * 的弱指纹极易在路人之间碰撞而产生改名误报。
 *
 * 因此要求候选至少提供一个「强信号」：
 * - 非空且相等的 clan；或
 * - 非哨兵的 score（>= 0）相等；或
 * - 双方皮肤名均非空且相等。
 * 仅靠 team（常为 0）不足以判定改名。
 */
export function hasStrongRenameSignal(previous: PresenceMatch, client: ServerClient): boolean {
  if (previous.clan.trim() !== '' && client.clan.trim() !== '') {
    return true
  }
  if (previous.score >= 0 && client.score >= 0 && previous.score === client.score) {
    return true
  }
  const previousSkin = previous.skin?.name.trim() ?? ''
  const clientSkin = client.skin?.name.trim() ?? ''
  if (previousSkin !== '' && clientSkin !== '' && previousSkin === clientSkin) {
    return true
  }
  return false
}

/**
 * 判断候选是否命中改名黑名单。
 * name 大小写不敏感精确匹配；clan 非空时须 name + clan 同时匹配。
 */
export function isBlacklisted(
  name: string,
  clan: string,
  blacklist: RenameBlacklistEntry[]
): boolean {
  const targetName = name.trim().toLowerCase()
  if (!targetName) {
    return false
  }
  const targetClan = clan.trim().toLowerCase()

  return blacklist.some((entry) => {
    if (entry.name.trim().toLowerCase() !== targetName) {
      return false
    }
    const entryClan = entry.clan.trim().toLowerCase()
    return entryClan === '' || entryClan === targetClan
  })
}

/** 皮肤比较：任一方无皮肤名视为「不构成排除证据」，两边都有名则必须完全一致。 */
export function sameSkin(a: ServerClient['skin'], b: ServerClient['skin']): boolean {
  const aName = a?.name.trim() ?? ''
  const bName = b?.name.trim() ?? ''
  if (!aName || !bName) {
    return true
  }
  if (aName !== bName) {
    return false
  }
  return (
    (a?.colorBody ?? null) === (b?.colorBody ?? null) &&
    (a?.colorFeet ?? null) === (b?.colorFeet ?? null)
  )
}

/**
 * 带状态的改名判定器：在纯函数之上加一层「别名缓存」。
 *
 * 缓存的意义：玩家改名后的第一个观测轮次判定出 Bob，若下一轮 servers.json 暂时
 * 没把 Bob 算进那台服务器（数据抖动），没有缓存就会立刻退回原名匹配 → 判离线 → 又上线，
 * 制造一次假离线。缓存让判定在「仍在那台服务器上」时保持连续。
 *
 * 失效条件（与纯函数一一对应，避免缓存变成不可解释的隐藏状态）：
 *   - 原名重新命中 → 立刻删除缓存（玩家改回去了，或我们误判了）；
 *   - 缓存身份仍在那台服务器上 → 继续采用；
 *   - 缓存身份还在线但换了服务器 → 删除缓存，交给 tracker 的 server-change 处理；
 *   - 缓存身份彻底消失 → 删除缓存，回到纯函数判定。
 */
export class RenameDetector {
  private readonly aliases = new Map<number, RenameAlias>()
  private playerIndexLookup: PlayerIndexLookup | null = null

  /** 注入玩家索引核对函数；传 null 表示跳过佐证（索引未就绪）。 */
  setPlayerIndexLookup(lookup: PlayerIndexLookup | null): void {
    this.playerIndexLookup = lookup
  }

  /** 当前缓存的别名（诊断用，返回副本）。 */
  aliasOf(playerId: number): RenameAlias | null {
    const alias = this.aliases.get(playerId)
    return alias ? { ...alias } : null
  }

  /** 清空所有缓存（watchlist 重建、引擎重置时调用）。 */
  reset(): void {
    this.aliases.clear()
  }

  /**
   * 解析某个关注玩家本轮的命中。
   *
   * @param player 关注玩家（原名 + clan）
   * @param servers 本轮服务器列表（detectRename 需要按地址找回上一轮那台）
   * @param index 客户端索引
   * @param watchedNames 所有关注玩家的名字（小写），用于排除「同名但其实是别人」
   * @param blacklist 改名黑名单
   * @param previous 该玩家上一轮命中的 match（tracker 提供），没有则为 null
   */
  resolve(
    player: WatchPlayer,
    servers: ServerInfo[],
    index: ClientMatchIndex,
    watchedNames: Set<string>,
    blacklist: RenameBlacklistEntry[],
    previous: PresenceMatch | null
  ): ResolveResult {
    const original = matchClients(player.name, player.clan, index)
    if (original.length > 0) {
      this.aliases.delete(player.id)
      return { matches: original, rename: null }
    }

    const alias = this.aliases.get(player.id)
    if (alias) {
      const aliasMatches = matchClients(alias.name, alias.clan, index).filter(
        (entry) => !isBlacklisted(entry.name, entry.clan, blacklist)
      )
      const stillOnAliasServer = aliasMatches.filter(
        (entry) => entry.serverAddress === alias.serverAddress
      )
      if (stillOnAliasServer.length > 0) {
        return { matches: stillOnAliasServer, rename: null }
      }
      this.aliases.delete(player.id)
      if (aliasMatches.length > 0) {
        // 别名身份还在线，只是换了服务器：交给 tracker 的 server-change，不在这里猜。
        return { matches: [], rename: null }
      }
    }

    if (previous) {
      const candidate = detectRename(
        previous,
        servers,
        watchedNames,
        blacklist,
        this.playerIndexLookup
      )
      if (candidate) {
        this.aliases.set(player.id, {
          name: candidate.name,
          clan: candidate.clan,
          serverAddress: candidate.serverAddress
        })
        return {
          matches: [candidate],
          rename: { from: previous.name, to: candidate.name }
        }
      }
    }

    return { matches: [], rename: null }
  }
}
