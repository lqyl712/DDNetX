import type { ServerInfo, ServerSort } from '@shared/contracts'
import { formatLocationLabel } from '@/utils/format'

export interface ServerListFilter {
  search?: string
  onlineOnly?: boolean
  location?: string
}

/** 查询某个地址的延迟；未探测返回 undefined，探测失败返回 null。 */
export type PingLookup = (address: string) => number | null | undefined

/** 按关键词（名称/地图/模式/地区）、在线状态与地区筛选服务器。 */
export function filterServers(servers: ServerInfo[], filter: ServerListFilter = {}): ServerInfo[] {
  const query = filter.search?.trim().toLocaleLowerCase() ?? ''
  return servers.filter((server) => {
    if (filter.onlineOnly && server.playerCount <= 0) {
      return false
    }
    if (filter.location && server.location !== filter.location) {
      return false
    }
    if (!query) {
      return true
    }
    // 除原始字段外，也匹配本地化地区名（例如输入「中国」能命中 `AS:CN`）。
    return [server.name, server.map, server.gameType, server.location, formatLocationLabel(server.location)].some(
      (value) => value.toLocaleLowerCase().includes(query)
    )
  })
}

/**
 * 服务器排序。
 * 默认按人数降序 —— master 返回的顺序与热度无关，按原顺序展示会让人
 * 「看不到中国服务器」；'ping' 由客户端实测延迟，未探测到的排在最后。
 */
export function sortServers(servers: ServerInfo[], sort: ServerSort, pingFor: PingLookup): ServerInfo[] {
  const copy = [...servers]
  if (sort === 'name') {
    return copy.sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
  }
  if (sort === 'location') {
    return copy.sort((a, b) => a.location.localeCompare(b.location) || b.playerCount - a.playerCount)
  }
  if (sort === 'ping') {
    return copy.sort((a, b) => {
      const pingA = pingFor(a.address)
      const pingB = pingFor(b.address)
      const valueA = typeof pingA === 'number' ? pingA : Number.POSITIVE_INFINITY
      const valueB = typeof pingB === 'number' ? pingB : Number.POSITIVE_INFINITY
      if (valueA !== valueB) {
        return valueA - valueB
      }
      return b.playerCount - a.playerCount || a.name.localeCompare(b.name)
    })
  }
  return copy.sort((a, b) => b.playerCount - a.playerCount || a.name.localeCompare(b.name))
}

/** 由已加载的服务器推导地区筛选项（按数量降序，其次按地区名）。 */
export function buildLocationOptions(servers: ServerInfo[]): Array<{ location: string; count: number }> {
  const counts = new Map<string, number>()
  for (const server of servers) {
    const location = server.location.trim()
    if (!location) {
      continue
    }
    counts.set(location, (counts.get(location) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([location, count]) => ({ location, count }))
    .sort((a, b) => b.count - a.count || a.location.localeCompare(b.location))
}
