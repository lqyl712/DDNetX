import type { ServerInfo } from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { buildLocationOptions, filterServers, sortServers } from '@/utils/server-list'

function makeServer(overrides: Partial<ServerInfo> & { name: string }): ServerInfo {
  return {
    address: '1.1.1.1:8303',
    addresses: [],
    location: 'EU:DE',
    gameType: 'DDraceNetwork',
    version: '0.6',
    map: 'Test',
    mapSha256: '',
    maxPlayers: 16,
    maxClients: 16,
    passworded: false,
    requiresLogin: false,
    playerCount: 0,
    clients: [],
    clientsReported: true,
    ...overrides
  }
}

const servers: ServerInfo[] = [
  makeServer({ name: 'DE Empty', location: 'EU:DE', address: '1.1.1.1:8303', playerCount: 0 }),
  makeServer({ name: 'CN Busy', location: 'AS:CN', address: '2.2.2.2:8303', playerCount: 82 }),
  makeServer({ name: 'CN Idle', location: 'AS:CN', address: '3.3.3.3:8303', playerCount: 1 }),
  makeServer({ name: 'US Busy', location: 'NA:US', address: '4.4.4.4:8303', playerCount: 45 })
]

describe('服务器列表筛选与排序', () => {
  it('默认按人数降序，热门服务器（含中国服）排到最前', () => {
    const result = sortServers(servers, 'players', () => undefined)
    expect(result.map((item) => item.name)).toEqual(['CN Busy', 'US Busy', 'CN Idle', 'DE Empty'])
  })

  it('按地区筛选只保留该地区服务器', () => {
    expect(filterServers(servers, { location: 'AS:CN' }).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle'
    ])
  })

  it('关键词可命中地区与名称', () => {
    expect(filterServers(servers, { search: 'cn' }).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle'
    ])
    expect(filterServers(servers, { search: 'idle' }).map((item) => item.name)).toEqual(['CN Idle'])
  })

  it('关键词可命中本地化地区名（输入「中国」找到 AS:CN 服务器）', () => {
    expect(filterServers(servers, { search: '中国' }).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle'
    ])
  })

  it('仅在线筛选会剔除空服', () => {
    expect(filterServers(servers, { onlineOnly: true }).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle',
      'US Busy'
    ])
  })

  it('按延迟升序，未探测到的排在最后', () => {
    const pings: Record<string, number | null> = {
      '2.2.2.2:8303': 180,
      '3.3.3.3:8303': 40,
      '4.4.4.4:8303': null
    }
    const result = sortServers(servers, 'ping', (address) => pings[address])
    expect(result.map((item) => item.name)).toEqual(['CN Idle', 'CN Busy', 'US Busy', 'DE Empty'])
  })

  it('按名称与地区排序', () => {
    expect(sortServers(servers, 'name', () => undefined).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle',
      'DE Empty',
      'US Busy'
    ])
    expect(sortServers(servers, 'location', () => undefined).map((item) => item.name)).toEqual([
      'CN Busy',
      'CN Idle',
      'DE Empty',
      'US Busy'
    ])
  })

  it('地区选项按数量降序推导', () => {
    expect(buildLocationOptions(servers)).toEqual([
      { location: 'AS:CN', count: 2 },
      { location: 'EU:DE', count: 1 },
      { location: 'NA:US', count: 1 }
    ])
  })
})
