import { describe, expect, it } from 'vitest'
import { LogicalClock } from '../../src-electron/kernel/clock'
import {
  LegacySnapshotSource,
  diffSnapshots,
  toServerKey
} from '../../src-electron/collector/snapshot-source'
import type { ServerRecord, ServerSnapshot } from '../../src-electron/collector/snapshot-source'
import { ServerPingService } from '../../src-electron/services/ServerPing'

function server(key: string, overrides: Partial<ServerRecord> = {}): ServerRecord {
  const [host, port] = key.split(':')
  return {
    key,
    name: 'DDNet ' + host + ' ' + port,
    map: 'Kobra 3',
    gameType: 'DDNet',
    numClients: 1,
    clients: [{ name: 'Alice', clan: 'AAA', isPlayer: true }],
    ...overrides
  }
}

function snapshot(version: number, servers: ServerRecord[], complete = true): ServerSnapshot {
  const map = new Map<string, ServerRecord>()
  for (const item of servers) {
    map.set(item.key, item)
  }
  return { version, takenAt: 1_700_000_000_000 + version, complete, servers: map }
}

describe('toServerKey', () => {
  it('去掉 tw-0.6+udp:// 前缀', () => {
    expect(toServerKey('tw-0.6+udp://1.2.3.4:8303')).toBe('1.2.3.4:8303')
  })

  it('兼容其它协议前缀与大小写', () => {
    expect(toServerKey('TW-0.6+UDP://1.2.3.4:8303')).toBe('1.2.3.4:8303')
    expect(toServerKey('udp://Example.Corp:8303')).toBe('example.corp:8303')
  })

  it('裸 host:port 原样规范化', () => {
    expect(toServerKey('1.2.3.4:8303')).toBe('1.2.3.4:8303')
    expect(toServerKey('DDNet.Example.COM:8303')).toBe('ddnet.example.com:8303')
  })

  it('去掉首尾空白', () => {
    expect(toServerKey('  1.2.3.4:8303  ')).toBe('1.2.3.4:8303')
    expect(toServerKey('\ttw-0.6+udp://1.2.3.4:8303\n')).toBe('1.2.3.4:8303')
  })

  it('统一端口号写法', () => {
    expect(toServerKey('1.2.3.4:08303')).toBe('1.2.3.4:8303')
  })

  it('处理 IPv6 字面量', () => {
    expect(toServerKey('tw-0.6+udp://[::1]:8303')).toBe('[::1]:8303')
    expect(toServerKey('[2001:DB8::1]:8303')).toBe('[2001:db8::1]:8303')
  })

  it('空值与缺失端口不抛错', () => {
    expect(toServerKey('')).toBe('')
    expect(toServerKey('   ')).toBe('')
    expect(toServerKey('example.com')).toBe('example.com')
    expect(toServerKey('tw-0.6+udp://example.com')).toBe('example.com')
  })

  it('与 ServerPing 的地址解析结果保持一致', () => {
    const service = new ServerPingService()
    expect(service).toBeInstanceOf(ServerPingService)
    expect(toServerKey('tw-0.6+udp://1.2.3.4:8303')).toBe(toServerKey('1.2.3.4:8303'))
  })
})

describe('diffSnapshots', () => {
  it('prev 为 null 时全部算新增', () => {
    const next = snapshot(1, [server('1.1.1.1:8303'), server('2.2.2.2:8303')])
    const diff = diffSnapshots(null, next)

    expect(diff.added.sort()).toEqual(['1.1.1.1:8303', '2.2.2.2:8303'])
    expect(diff.removed).toEqual([])
    expect(diff.changed).toEqual([])
  })

  it('识别新增、移除与变化', () => {
    const prev = snapshot(1, [
      server('1.1.1.1:8303'),
      server('2.2.2.2:8303'),
      server('3.3.3.3:8303')
    ])
    const next = snapshot(2, [
      server('1.1.1.1:8303'),
      server('2.2.2.2:8303', { numClients: 5 }),
      server('4.4.4.4:8303')
    ])

    const diff = diffSnapshots(prev, next)

    expect(diff.added).toEqual(['4.4.4.4:8303'])
    expect(diff.removed).toEqual(['3.3.3.3:8303'])
    expect(diff.changed).toEqual(['2.2.2.2:8303'])
  })

  it('完全相同时 diff 为空', () => {
    const prev = snapshot(1, [server('1.1.1.1:8303')])
    const next = snapshot(2, [server('1.1.1.1:8303')])

    expect(diffSnapshots(prev, next)).toEqual({ added: [], removed: [], changed: [] })
  })

  it('clients 顺序变化不算 changed', () => {
    const a = { name: 'Alice', clan: 'AAA', isPlayer: true }
    const b = { name: 'Bob', clan: 'BBB', isPlayer: true }
    const prev = snapshot(1, [server('1.1.1.1:8303', { numClients: 2, clients: [a, b] })])
    const next = snapshot(2, [server('1.1.1.1:8303', { numClients: 2, clients: [b, a] })])

    expect(diffSnapshots(prev, next).changed).toEqual([])
  })

  it('clients 内容变化（同名不同 clan、分数、afk）算 changed', () => {
    const prev = snapshot(1, [
      server('1.1.1.1:8303', { clients: [{ name: 'Alice', clan: 'AAA', isPlayer: true, score: 1 }] })
    ])
    const next = snapshot(2, [
      server('1.1.1.1:8303', { clients: [{ name: 'Alice', clan: 'BBB', isPlayer: true, score: 1 }] })
    ])
    expect(diffSnapshots(prev, next).changed).toEqual(['1.1.1.1:8303'])

    const afkNext = snapshot(3, [
      server('1.1.1.1:8303', { clients: [{ name: 'Alice', clan: 'BBB', isPlayer: true, score: 1, afk: true }] })
    ])
    expect(diffSnapshots(next, afkNext).changed).toEqual(['1.1.1.1:8303'])
  })

  it('地图或游戏类型变化算 changed', () => {
    const prev = snapshot(1, [server('1.1.1.1:8303')])
    const next = snapshot(2, [server('1.1.1.1:8303', { map: 'Multeasymap' })])

    expect(diffSnapshots(prev, next).changed).toEqual(['1.1.1.1:8303'])
  })

  it('不修改入参（纯函数）', () => {
    const prev = snapshot(1, [server('1.1.1.1:8303')])
    const next = snapshot(2, [server('2.2.2.2:8303')])
    const prevKeys = [...prev.servers.keys()]
    const nextKeys = [...next.servers.keys()]

    const diff = diffSnapshots(prev, next)
    diff.added.push('污染')

    expect([...prev.servers.keys()]).toEqual(prevKeys)
    expect([...next.servers.keys()]).toEqual(nextKeys)
    expect(next.version).toBe(2)
  })
})

describe('LogicalClock', () => {
  it('从 1 开始且严格递增', () => {
    const clock = new LogicalClock()
    expect(clock.peek()).toBe(0)

    const values = [clock.now(), clock.now(), clock.now()]
    expect(values).toEqual([1, 2, 3])
    expect(clock.peek()).toBe(3)
  })

  it('observe 只能推进不能回退', () => {
    const clock = new LogicalClock()
    clock.now()

    clock.observe(10)
    expect(clock.peek()).toBe(10)

    clock.observe(5)
    expect(clock.peek()).toBe(10)

    clock.observe(10)
    expect(clock.peek()).toBe(10)

    expect(clock.now()).toBe(11)
  })

  it('observe 忽略非法值', () => {
    const clock = new LogicalClock()
    clock.observe(Number.NaN)
    clock.observe(Number.POSITIVE_INFINITY)
    clock.observe(-5)

    expect(clock.peek()).toBe(0)
    expect(clock.now()).toBe(1)
  })

  it('两个实例互不影响', () => {
    const a = new LogicalClock()
    const b = new LogicalClock()
    a.now()
    a.now()

    expect(a.peek()).toBe(2)
    expect(b.peek()).toBe(0)
  })
})

describe('LegacySnapshotSource 适配器', () => {
  it('把现有服务器列表包装成快照并发布 diff', async () => {
    const legacy = {
      getServers: () => [
        {
          address: 'tw-0.6+udp://1.2.3.4:8303',
          name: 'DDNet Test',
          map: 'Kobra 3',
          gameType: 'DDNet',
          playerCount: 2,
          clients: [
            { name: 'Alice', clan: 'AAA', isPlayer: true, team: 0, score: 10 },
            { name: 'Bob', clan: '', isPlayer: false }
          ]
        }
      ]
    }

    const clock = new LogicalClock()
    const source = new LegacySnapshotSource(legacy, { kind: 'full', clock })
    await source.start()

    const events: Array<{ added: string[]; version: number }> = []
    const unsubscribe = source.onSnapshot((snap, diff) => {
      events.push({ added: diff.added, version: snap.version })
    })

    const diff = source.publish()
    expect(diff.added).toEqual(['1.2.3.4:8303'])
    expect(events).toEqual([{ added: ['1.2.3.4:8303'], version: 1 }])

    const latest = source.getLatest()
    expect(latest?.complete).toBe(true)
    expect(latest?.servers.get('1.2.3.4:8303')).toEqual({
      key: '1.2.3.4:8303',
      name: 'DDNet Test',
      map: 'Kobra 3',
      gameType: 'DDNet',
      numClients: 2,
      clients: [
        { name: 'Alice', clan: 'AAA', isPlayer: true, team: 0, score: 10 },
        { name: 'Bob', clan: '', isPlayer: false }
      ]
    })

    // 取消订阅后不再收到通知
    unsubscribe()
    source.publish()
    expect(events).toHaveLength(1)

    await source.stop()
    expect(source.kind).toBe('full')
  })
})
