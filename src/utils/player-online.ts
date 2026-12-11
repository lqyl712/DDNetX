import type { PresenceMatch, PresenceSnapshot, ServerInfo } from '@shared/contracts'

/**
 * 玩家在线状态。
 *
 * 三态而不是两态，核心论据是**空列表不可证伪**——不是「刷新慢」这么简单。
 *
 * 一台服务器返回 `clients: []`，至少有三种互斥的可能：
 *   1. 真的没人；
 *   2. 这份数据是过期的（上游对单台服的 clients 刷新周期几十秒级，
 *      本地 5 秒一轮看到的仍可能是几十秒前的旧快照）；
 *   3. master 这一轮查询该服失败，于是回落成空。
 *
 * 2026-12-11 实测（master1）：对「上一轮非空、这一轮变空」的转移组做 UDP 直查，
 * 31 台有响应的里 **14 台实际有人（45.2%）**；而「连续两轮都为空」的对照组
 * 28 台有响应、只有 1 台有人（3.6%）。45 轮 × 4 秒跟踪 1440 台，202 台出现过
 * 空列表，空窗 P90 = 116 秒、最长 164 秒；60 台「变空」的服务器里 130 秒内
 * 有 26 台恢复，中位数 21.9 秒，其中 10 台恢复后玩家名单与掉线前完全一致。
 *
 * 也就是说：**「快照里没有他」连「那台服没人」都证明不了**，更证明不了他离线。
 * 因此「这一帧没有观测到」必须单独表达成 `unknown`，绝不可折叠成 `offline`。
 * 见 shared/contracts.ts 中 `ServerInfo.clientsReported` 的实测结论。
 */
export type PlayerOnlineState = 'online' | 'unknown' | 'offline'

export interface PlayerOnlineInfo {
  state: PlayerOnlineState
  match: PresenceMatch | null
  /** 判定依据：关注快照 / 服务器列表 / 无 */
  source: 'presence' | 'servers' | 'none'
}

/** 与 watchlist-groups 保持一致的规范化：去空白 + 小写。 */
function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase()
}

/**
 * 解析某个玩家当前的在线状态。
 *
 * 为什么不能判离线：`PresenceSnapshot.complete` 为 false 时是分片/部分快照
 * （master clients 只覆盖一部分服务器，且各服刷新周期不同），此时「快照里
 * 没有他」只能说明没观测到，不能说明他不在线。所以：
 *
 *   1. 只有后端明确给出 `state === 'offline'` 且 `complete === true` 才返回 offline；
 *   2. 其余所有情况（包括完全没有快照、完全没有命中）一律返回 unknown；
 *   3. 服务器列表命中是「额外证据」，命中即可判在线，未命中仍然不判离线。
 *
 * 这条规则是硬约束，见 shared/contracts.ts 中 PresenceSnapshot.complete 的注释。
 */
export function resolvePlayerOnline(
  name: string,
  presence: PresenceSnapshot | null,
  servers: ServerInfo[]
): PlayerOnlineInfo {
  const target = normalizeName(name)
  if (!target) {
    return { state: 'unknown', match: null, source: 'none' }
  }

  // 1) 关注快照优先：后端已经做过跨源聚合，可信度高于前端自己扫服务器列表。
  const watched = (presence?.watched ?? []).find(
    (item) => normalizeName(item.name) === target
  )
  if (watched) {
    const firstMatch = watched.matches[0]
    if (watched.state === 'online' && firstMatch) {
      return { state: 'online', match: firstMatch, source: 'presence' }
    }
    if (watched.state === 'offline') {
      // 分片快照下的 offline 没有证据力，降级为未知（宁慢勿错）。
      const complete = presence?.complete !== false
      return complete
        ? { state: 'offline', match: null, source: 'presence' }
        : { state: 'unknown', match: null, source: 'presence' }
    }
    // online 但没有 match、或 state === 'unknown'：都只能算未观测到。
    return { state: 'unknown', match: null, source: 'presence' }
  }

  // 2) 关注列表里没有（或没有匹配到）：直接扫服务器列表的 clients。
  for (const server of servers) {
    const client = server.clients.find((item) => normalizeName(item.name) === target)
    if (!client) {
      continue
    }
    return {
      state: 'online',
      source: 'servers',
      match: {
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
  }

  // 3) 没有任何证据：未观测到，而不是离线。
  return { state: 'unknown', match: null, source: 'none' }
}
