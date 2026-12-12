import { describe, expect, it, vi } from 'vitest'
import type { ServerInfo, WatchPlayer } from '../../shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import { NotificationService } from '../../src-electron/services/Notifications'
import {
  PresenceService,
  PresenceTracker,
  buildClientIndex,
  findMatches,
  isBlacklisted,
  missThresholdFor
} from '../../src-electron/services/Presence'

describe('presence 客户端索引', () => {
  it('索引化匹配与逐次构建索引的结果一致', () => {
    const servers: ServerInfo[] = [
      server('a', [client('Alice', 'AAA'), client('Bob', ''), client('alice', '')]),
      server('b', [client('Alice', 'BBB'), client('Bob', 'XYZ')])
    ]
    const players = [watchPlayer(1, 'Alice', 'AAA'), watchPlayer(2, 'Bob'), watchPlayer(3, 'Nobody')]
    const index = buildClientIndex(servers)

    for (const player of players) {
      expect(findMatches(player, servers, index)).toEqual(findMatches(player, servers))
    }
  })

  it('同名不同 clan 分别命中，且大小写不敏感', () => {
    const servers: ServerInfo[] = [
      server('a', [client('Alice', 'AAA'), client('ALICE', 'bbb')]),
      server('b', [client('alice', 'AAA')])
    ]
    const index = buildClientIndex(servers)

    const aaa = findMatches(watchPlayer(1, 'ALICE', 'aaa'), servers, index)
    expect(aaa.map((entry) => entry.serverAddress)).toEqual(['a', 'b'])
    expect(aaa.every((entry) => entry.clan.trim().toLowerCase() === 'aaa')).toBe(true)

    const bbb = findMatches(watchPlayer(2, 'alice', 'BBB'), servers, index)
    expect(bbb).toHaveLength(1)
    expect(bbb[0]).toMatchObject({ serverAddress: 'a', clan: 'bbb' })
  })

  it('无匹配时返回空数组', () => {
    const servers: ServerInfo[] = [server('a', [client('Alice', 'AAA')])]
    expect(findMatches(watchPlayer(9, 'Zoe'), servers, buildClientIndex(servers))).toEqual([])
  })
})

describe('presence 去抖', () => {
  it('启动首次观察不通知，连续两次缺失才离线', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }

    expect(tracker.apply([online])).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }])).toEqual([])

    const transitions = tracker.apply([{ ...online, matches: [] }])
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({
      playerId: 1,
      type: 'offline'
    })
  })

  it('启动时已离线保持 unknown，不补发通知', () => {
    const tracker = new PresenceTracker()
    expect(tracker.apply([{ playerId: 2, name: 'Bob', clan: '', matches: [] }])).toEqual([])
    expect(tracker.snapshot([watchPlayer(2, 'Bob')], 'official').watched[0].state).toBe('unknown')
  })

  it('名称与可选 clan 匹配多服务器', () => {
    const servers: ServerInfo[] = [
      server('a', [client('Alice', 'AAA'), client('Alice', 'BBB')]),
      server('b', [client('Alice', 'AAA')])
    ]

    expect(findMatches(watchPlayer(1, 'Alice', 'AAA'), servers).map((entry) => entry.serverAddress)).toEqual([
      'a',
      'b'
    ])
    expect(findMatches(watchPlayer(1, 'Alice'), servers)).toHaveLength(3)
  })

  it('self presence 使用 settings identity，且启动不产生通知', async () => {
    const database = new AppDatabase(':memory:')
    const notifications = { create: vi.fn() }
    const service = new PresenceService(
      {
        getServers: async () => ({
          servers: [server('self-server', [client('Alice', 'AAA')])],
          total: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          source: 'official' as const,
          complete: true
        })
      } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      notifications as never,
      database,
      {
        get: () => ({
          identity: { playerName: 'Alice', clan: 'AAA', source: 'config' as const }
        })
      } as never
    )

    const snapshot = await service.refresh()
    expect(snapshot.self).toMatchObject({
      name: 'Alice',
      clan: 'AAA',
      state: 'online'
    })
    expect(snapshot.self?.matches[0].serverAddress).toBe('self-server')
    expect(snapshot.selfServer?.address).toBe('self-server')
    expect(snapshot.selfServer?.clients.some((client) => client.name === 'Alice')).toBe(true)
    expect(notifications.create).not.toHaveBeenCalled()
    database.close()
  })

  it('并发 refresh 单飞，启动失败被捕获并上报 sync-progress error', async () => {
    let resolveServers!: (value: unknown) => void
    const getServers = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveServers = resolve
        })
    )
    const database = new AppDatabase(':memory:')
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const }
        })
      } as never
    )

    const first = service.refresh()
    const second = service.refresh()
    await vi.waitFor(() => expect(getServers).toHaveBeenCalledTimes(1))
    resolveServers({
      servers: [],
      total: 0,
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: 'official'
    })
    const concurrentSnapshot = await first
    await second
    expect(concurrentSnapshot.self).toBeNull()
    expect(concurrentSnapshot.selfServer).toBeNull()
    database.close()

    const failingDatabase = new AppDatabase(':memory:')
    const failing = new PresenceService(
      { getServers: async () => Promise.reject(new Error('offline')) } as never,
      { list: async () => [] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      failingDatabase,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const }
        })
      } as never
    )
    const progress = vi.fn()
    failing.setProgressListener(progress)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      failing.start(60_000)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({ task: 'presence', state: 'error', message: 'offline' })
      )
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      failing.stop()
      process.off('unhandledRejection', unhandled)
      failingDatabase.close()
    }
  })

  it('server-change 关闭旧会话并打开新会话', async () => {
    const database = new AppDatabase(':memory:')
    database.run(
      `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
       VALUES (1, 'Alice', 'AAA', '', '', 1, 'manual', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
    )
    const addresses = ['server-a', 'server-b']
    const getServers = vi.fn(async () => ({
      servers: [server(addresses.shift() ?? 'server-b', [client('Alice', 'AAA')])],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const }
        })
      } as never
    )

    await service.refresh()
    await service.refresh()

    const sessions = database.all<{
      ended_at: string | null
      server_address: string
    }>('SELECT ended_at, server_address FROM player_sessions ORDER BY id')
    expect(sessions).toHaveLength(2)
    expect(sessions[0]).toMatchObject({
      server_address: 'server-a'
    })
    expect(sessions[0]?.ended_at).not.toBeNull()
    expect(sessions[1]).toMatchObject({
      ended_at: null,
      server_address: 'server-b'
    })
    database.close()
  })
})

describe('presence 改名监控', () => {
  it('玩家从观测中消失时，离线转换仍使用上一轮名字', () => {
    const tracker = new PresenceTracker()
    const observation = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }

    expect(tracker.apply([observation])).toEqual([])
    expect(tracker.apply([observation])).toEqual([])
    expect(tracker.apply([])).toEqual([])

    const transitions = tracker.apply([])
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ playerId: 1, type: 'offline', name: 'Alice' })
  })

  it('识别改名：同服务器指纹一致的唯一候选判定为改名，不产生离线事件', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({ identity: { playerName: '', clan: '', source: 'manual' as const } })
      } as never
    )

    await service.refresh()
    const snapshot = await service.refresh()

    // 2 条：① 首轮观测到 Alice 在线 → 会话新开 → online（好友动态要有内容，且带 map）；
    //       ② 第二轮识别改名 → rename。
    expect(history.record).toHaveBeenCalledTimes(2)
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'online', playerName: 'Alice', map: 'Linear' })
    )
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'rename',
        playerName: 'Alice',
        payload: { from: 'Alice', to: 'Bob' }
      })
    )
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    expect(snapshot.watched[0]).toMatchObject({ state: 'online' })
    expect(snapshot.watched[0].matches[0].name).toBe('Bob')
    database.close()
  })

  it('同名不同 clan 的第三方不会被误判为改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Alice', 'BBB')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({ identity: { playerName: '', clan: '', source: 'manual' as const } })
      } as never
    )

    await service.refresh()
    const snapshot = await service.refresh()

    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename' }))
    expect(snapshot.watched[0].state).toBe('online')
    database.close()
  })

  it('同服务器存在两个同指纹候选时不判定改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA'), client('Carl', 'AAA')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({ identity: { playerName: '', clan: '', source: 'manual' as const } })
      } as never
    )

    await service.refresh()
    await service.refresh()

    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename' }))
    database.close()
  })

  it('好友换服务器后别名失效，回落到原名匹配', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])],
      [server('server-b', [client('Bob', 'AAA')])],
      [server('server-b', [client('Alice', 'AAA')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({ identity: { playerName: '', clan: '', source: 'manual' as const } })
      } as never
    )

    await service.refresh()
    await service.refresh()
    await service.refresh()
    const snapshot = await service.refresh()

    // 3 条：① 会话新开的 online；② 改名 rename；③ 换服 server-change。
    expect(history.record).toHaveBeenCalledTimes(3)
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'online', map: 'Linear' })
    )
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'rename', payload: { from: 'Alice', to: 'Bob' } })
    )
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'server-change', serverAddress: 'server-b' })
    )
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    expect(snapshot.watched[0].matches[0]).toMatchObject({ name: 'Alice', serverAddress: 'server-b' })
    database.close()
  })
})

function seedWatchPlayer(database: AppDatabase, id: number, name: string, clan: string): void {
  database.run(
    `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 1, 'manual', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    id,
    name,
    clan
  )
}

function match(name: string, clan: string, serverAddress: string) {
  return {
    name,
    clan,
    serverAddress,
    serverName: serverAddress,
    serverLocation: '',
    map: 'Linear',
    gameType: 'DDraceNetwork',
    score: 0,
    team: 0,
    afk: false,
    skin: null
  }
}

function watchPlayer(id: number, name: string, clan = ''): WatchPlayer {
  return {
    id,
    name,
    clan,
    category: '',
    note: '',
    enabled: true,
    starred: false,
    starGroup: '',
    source: 'manual',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function client(name: string, clan: string): ServerInfo['clients'][number] {
  return {
    name,
    clan,
    country: -1,
    score: 0,
    isPlayer: true,
    afk: false,
    team: 0,
    skin: null
  }
}

function server(address: string, clients: ServerInfo['clients']): ServerInfo {
  return {
    address,
    addresses: [address],
    name: address,
    location: '',
    gameType: 'DDraceNetwork',
    version: '',
    map: 'Linear',
    mapSha256: '',
    maxPlayers: 64,
    maxClients: 64,
    passworded: false,
    requiresLogin: false,
    playerCount: clients.length,
    clients,
    clientsReported: true
  }
}

describe('presence 三态：分片快照缺失判 unknown', () => {
  it('complete=false 且玩家所在服务器未被覆盖时产出 unknown 而非 offline', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }
    const shard = { complete: false, servers: new Set(['server-x', 'server-y']) }

    expect(tracker.apply([online])).toEqual([])

    // 分片快照只覆盖 server-x / server-y，看不到 server-a，但不能断言离线。
    const first = tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    expect(first).toEqual([])

    const second = tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ playerId: 1, type: 'unknown', notify: false })
    expect(
      tracker.snapshot([watchPlayer(1, 'Alice', 'AAA')], 'official').watched[0].state
    ).toBe('unknown')
  })

  it('complete=true 时同样的缺失仍然判 offline', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }

    expect(tracker.apply([online])).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }], new Date(), 2, { complete: true })).toEqual([])

    const transitions = tracker.apply([{ ...online, matches: [] }], new Date(), 2, { complete: true })
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ type: 'offline', notify: true })
  })

  it('分片快照覆盖了玩家上次所在服务器时，缺失可判 offline', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }
    const shard = { complete: false, servers: new Set(['server-a', 'server-b']) }

    expect(tracker.apply([online])).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)).toEqual([])

    const transitions = tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ type: 'offline' })
  })

  it('未提供覆盖范围集合时，分片快照一律不判离线', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }
    const shard = { complete: false }

    expect(tracker.apply([online])).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)).toEqual([])

    const transitions = tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ type: 'unknown' })
  })

  it('unknown 之后拿到全量快照会收敛为 offline（不再重复通知）', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }
    const shard = { complete: false, servers: new Set(['server-x']) }

    expect(tracker.apply([online])).toEqual([])
    tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    const unknown = tracker.apply([{ ...online, matches: [] }], new Date(), 2, shard)
    expect(unknown[0]).toMatchObject({ type: 'unknown' })

    const converged = tracker.apply([{ ...online, matches: [] }], new Date(), 2, { complete: true })
    expect(converged).toHaveLength(1)
    expect(converged[0]).toMatchObject({ type: 'offline', notify: false })
    expect(
      tracker.snapshot([watchPlayer(1, 'Alice', 'AAA')], 'official').watched[0].state
    ).toBe('offline')
  })

  it('PresenceService 当前全量拉取，缺失仍按 offline 处理（行为不变）', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      []
    ]
    // server-a 必须每一轮都出现在 reportedKeys 里：本用例断言的是
    // 「那台服这一帧确实被看过了，人不在上面」→ offline，
    // 而不是「根本没看那台服」→ unknown（那是 presence-coverage.test.ts 的领域）。
    const getServers = vi.fn(async () => {
      const servers = rounds.shift() ?? []
      return {
        servers,
        total: servers.length,
        updatedAt: new Date().toISOString(),
        source: 'official' as const,
        complete: true,
        reportedKeys: ['server-a'],
        reportedCount: 1
      }
    })
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const },
          renameBlacklist: [],
          presenceRefreshSeconds: 5
        })
      } as never
    )

    // presenceRefreshSeconds = 5 → missThresholdFor(5000) = 36（窗口 180s，180000/5000=36）。
    // 按实际阈值循环，不写死轮数：前 threshold-1 轮仍 online，第 threshold 轮判 offline。
    const threshold = missThresholdFor(5000)
    expect(threshold).toBe(36)
    await service.refresh()
    for (let round = 0; round < threshold - 1; round += 1) {
      const midway = await service.refresh()
      expect(midway.watched[0].state).toBe('online')
    }
    const snapshot = await service.refresh()

    expect(history.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    expect(snapshot.watched[0].state).toBe('offline')
    database.close()
  })
})

describe('presence 自适应离线阈值', () => {
  /**
   * 去抖窗口在 2026-12-11 从 15s 上调到 180s（见 presence-core.ts 的注释）：
   * 实测上游空窗 P90 = 116 秒、最长 164 秒，15s 窗口比它短约 8 倍，
   * 是假离线最直接的可量化成因。180s 覆盖最长空窗并留余量。
   *
   * 因此这里所有期望值都按 180_000 / intervalMs 重新推导，
   * 不是「放宽断言」—— 下限（DEFAULT_MISS_THRESHOLD = 2）与取整规则都没变。
   */
  it('按刷新间隔计算去抖阈值（窗口 180s）', () => {
    // 180000 / 5000 = 36
    expect(missThresholdFor(5000)).toBe(36)
    // 180000 / 30000 = 6
    expect(missThresholdFor(30000)).toBe(6)
    // 180000 / 3000 = 60
    expect(missThresholdFor(3000)).toBe(60)
    // 180000 / 180000 = 1 → 夹到下限 2
    expect(missThresholdFor(180000)).toBe(2)
    // 非法输入一律回退默认值
    expect(missThresholdFor(0)).toBe(2)
    expect(missThresholdFor(Number.NaN)).toBe(2)
  })

  it('阈值为 3 时需要连续三次缺失才离线', () => {
    const tracker = new PresenceTracker()
    const online = {
      playerId: 1,
      name: 'Alice',
      clan: 'AAA',
      matches: [match('Alice', 'AAA', 'server-a')]
    }

    expect(tracker.apply([online], new Date(), 3)).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }], new Date(), 3)).toEqual([])
    expect(tracker.apply([{ ...online, matches: [] }], new Date(), 3)).toEqual([])

    const transitions = tracker.apply([{ ...online, matches: [] }], new Date(), 3)
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({ playerId: 1, type: 'offline' })
  })
})

describe('presence 改名黑名单', () => {
  it('isBlacklisted：name 大小写不敏感精确匹配，clan 非空须同时匹配', () => {
    const blacklist = [
      { name: 'Axiom', clan: '' },
      { name: 'Bob', clan: 'AAA' }
    ]
    expect(isBlacklisted('axiom', '', blacklist)).toBe(true)
    expect(isBlacklisted('AXIOM', 'XYZ', blacklist)).toBe(true)
    expect(isBlacklisted('Bob', 'AAA', blacklist)).toBe(true)
    expect(isBlacklisted('bob', 'aaa', blacklist)).toBe(true)
    expect(isBlacklisted('Bob', 'BBB', blacklist)).toBe(false)
    expect(isBlacklisted('Carl', '', blacklist)).toBe(false)
    expect(isBlacklisted('', '', blacklist)).toBe(false)
  })

  it('黑名单候选不会被判定为改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const },
          renameBlacklist: [{ name: 'Bob', clan: '' }],
          presenceRefreshSeconds: 5
        })
      } as never
    )

    await service.refresh()
    const snapshot = await service.refresh()

    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename' }))
    expect(snapshot.watched[0].state).toBe('online')
    database.close()
  })

  it('clan 非空的黑名单仅在 name+clan 同时匹配时生效', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])]
    ]
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const },
          renameBlacklist: [{ name: 'Bob', clan: 'BBB' }],
          presenceRefreshSeconds: 5
        })
      } as never
    )

    await service.refresh()
    await service.refresh()

    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'rename', payload: { from: 'Alice', to: 'Bob' } })
    )
    database.close()
  })
})

describe('presence 改名误判收敛', () => {
  function makeService(
    database: AppDatabase,
    rounds: ServerInfo[][],
    watch: WatchPlayer,
    settingsExtra: Record<string, unknown> = {}
  ) {
    const getServers = vi.fn(async () => ({
      servers: rounds.shift() ?? [],
      total: 1,
      updatedAt: new Date().toISOString(),
      source: 'official' as const,
      complete: true
    }))
    const history = { record: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watch] } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const },
          renameBlacklist: [],
          presenceRefreshSeconds: 5,
          ...settingsExtra
        })
      } as never
    )
    return { service, history }
  }

  it('空 clan + score 哨兵(-1) 的弱指纹候选不再误判为改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', '')
    const sentinel = { score: -1, team: 0, skin: null }
    const rounds: ServerInfo[][] = [
      [server('server-a', [{ ...client('Alice', ''), ...sentinel }])],
      [server('server-a', [{ ...client('Bob', ''), ...sentinel }])]
    ]
    const { service, history } = makeService(database, rounds, watchPlayer(1, 'Alice', ''))

    await service.refresh()
    await service.refresh()

    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename' }))
    database.close()
  })

  it('非哨兵 score 相等仍可判定改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', '')
    const scored = { score: 120, team: 0, skin: null }
    const rounds: ServerInfo[][] = [
      [server('server-a', [{ ...client('Alice', ''), ...scored }])],
      [server('server-a', [{ ...client('Bob', ''), ...scored }])]
    ]
    const { service, history } = makeService(database, rounds, watchPlayer(1, 'Alice', ''))

    await service.refresh()
    await service.refresh()

    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'rename', payload: { from: 'Alice', to: 'Bob' } })
    )
    database.close()
  })

  it('玩家索引就绪但候选名不存在时，不判定改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])]
    ]
    const { service, history } = makeService(database, rounds, watchPlayer(1, 'Alice', 'AAA'))
    service.setPlayerIndexLookup(() => false)

    await service.refresh()
    await service.refresh()

    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename' }))
    database.close()
  })

  it('玩家索引佐证通过时正常判定改名', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds: ServerInfo[][] = [
      [server('server-a', [client('Alice', 'AAA')])],
      [server('server-a', [client('Bob', 'AAA')])]
    ]
    const { service, history } = makeService(database, rounds, watchPlayer(1, 'Alice', 'AAA'))
    service.setPlayerIndexLookup(() => true)

    await service.refresh()
    await service.refresh()

    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'rename', payload: { from: 'Alice', to: 'Bob' } })
    )
    database.close()
  })
})

describe('presence 通知 eventKey 去重', () => {
  it('相同边沿的通知 key 可复现并被 INSERT OR IGNORE 去重', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    try {
      const database = new AppDatabase(':memory:')
      seedWatchPlayer(database, 1, 'Alice', 'AAA')
      const settings = {
        get: () => ({
          identity: { playerName: '', clan: '', source: 'manual' as const },
          renameBlacklist: [],
          presenceRefreshSeconds: 5,
          notifications: {
            enabled: true,
            online: true,
            offline: true,
            serverChange: true,
            milestones: true,
            finishes: true,
            quietHoursEnabled: false,
            quietHoursStart: '23:00',
            quietHoursEnd: '07:00'
          }
        })
      }
      const notifications = new NotificationService(database, settings as never)
      const watchlist = { list: async () => [watchPlayer(1, 'Alice', 'AAA')] }
      const history = { record: vi.fn() }

      const makeApi = () => {
        const rounds: ServerInfo[][] = [
          [server('server-a', [])],
          [server('server-a', [client('Alice', 'AAA')])]
        ]
        return {
          getServers: async () => ({
            servers: rounds.shift() ?? [],
            total: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
            source: 'official' as const,
            complete: true
          })
        }
      }

      const serviceA = new PresenceService(
        makeApi() as never,
        watchlist as never,
        history as never,
        notifications as never,
        database,
        settings as never
      )
      await serviceA.refresh()
      await serviceA.refresh()

      const serviceB = new PresenceService(
        makeApi() as never,
        watchlist as never,
        history as never,
        notifications as never,
        database,
        settings as never
      )
      await serviceB.refresh()
      await serviceB.refresh()

      const list = notifications.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({
        type: 'presence-online',
        eventKey: 'online:1:server-a:2026-01-01T00:00:00.000Z'
      })
      database.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
