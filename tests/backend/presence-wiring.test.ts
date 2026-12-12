/**
 * 阶段 D 接线验证：纯引擎以「旁路对比」方式接进 PresenceService。
 *
 * 核心命题（对应 docs/architecture/WIRING-PLAN.md 第六节验收标准）：
 *   1. legacy 模式下行为与接线前完全一致，且纯引擎一次都不跑
 *   2. shadow 模式下纯引擎真的跑了，但输出快照一字不改
 *   3. pure 模式下状态与转移由纯引擎驱动
 *   4. diffTransitions 能识别一致 / 类型不同 / 单边缺失
 *   5. 标识映射 legacy-watch-<id> 双向可逆
 *   6. 三模式来回切换不崩、不丢状态
 *   7. 设置项默认值为 legacy
 *
 * 这里用 vi.mock 把 reducePresence 包成 spy，但**保留真实实现**（默认委托原函数），
 * 因此「是否被调用」可断言，「产出是否正确」仍是真实引擎的行为。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerInfo, WatchPlayer } from '../../shared/contracts'
import {
  EMPTY_STATE,
  reducePresence,
  type Observation as PureObservation,
  type ReduceResult,
  type SnapshotMeta
} from '../../src-electron/domain/presence-engine'
import { AppDatabase } from '../../src-electron/services/Database'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../src-electron/services/Settings'
import {
  PresenceService,
  PresenceTracker,
  diffTransitions,
  missThresholdFor,
  toIdentityId,
  toPlayerId
} from '../../src-electron/services/Presence'
import { presenceEngineSchema, settingsPatchSchema } from '../../src-electron/utils/validation'

vi.mock('../../src-electron/domain/presence-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src-electron/domain/presence-engine')>()
  return {
    ...actual,
    reducePresence: vi.fn(actual.reducePresence)
  }
})

const reduceMock = vi.mocked(reducePresence)
const realReduce = await vi
  .importActual<typeof import('../../src-electron/domain/presence-engine')>(
    '../../src-electron/domain/presence-engine'
  )
  .then((module) => module.reducePresence)

beforeEach(() => {
  // 只清调用记录，必须保留真实实现（mockClear 不会像 mockReset 那样抹掉实现）。
  reduceMock.mockClear()
  reduceMock.mockImplementation(realReduce)
})

const T0 = '2026-01-01T00:00:00.000Z'

function client(name: string, clan: string): ServerInfo['clients'][number] {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: null }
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
    createdAt: T0,
    updatedAt: T0
  }
}

function seedWatchPlayer(database: AppDatabase, id: number, name: string, clan: string): void {
  database.run(
    `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 1, 'manual', ?, ?)`,
    id,
    name,
    clan,
    T0,
    T0
  )
}

function makeSettings(engine: 'legacy' | 'shadow' | 'pure' | undefined) {
  return {
    get: () => ({
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [],
      presenceRefreshSeconds: 5,
      ...(engine === undefined ? {} : { presenceEngine: engine })
    })
  }
}

/**
 * 一套「上线 → 保持 → 连续缺失至阈值离线 → 换服回来」的数据集。
 *
 * 缺失帧写成「server-a 报了空列表」而不是「一台服务器都没有」：
 * 后者等于「这一帧什么都没看见」，只能判 unknown；
 * 「server-a 报了空」才是「看过了，人不在上面」——那才该判 offline。
 *
 * 缺失帧数**按实际去抖阈值生成**，不写死：窗口 180s、5s 刷新 → 阈值 36，
 * 写死 3 轮根本跨不过阈值，这条用例会永远停在 online 而失去意义。
 */
const SCENARIO_THRESHOLD = missThresholdFor(5000)

/** 总帧数 = 2 帧在线 + 阈值帧缺失 + 1 帧离线稳态 + 1 帧换服回来。 */
const SCENARIO_ROUNDS = SCENARIO_THRESHOLD + 4

function scenarioRounds(): ServerInfo[][] {
  const rounds: ServerInfo[][] = [
    [server('server-a', [client('Alice', 'AAA')])],
    [server('server-a', [client('Alice', 'AAA')])]
  ]
  // 连续缺失：第 1 轮起累计 miss，达阈值那一轮转 offline。
  for (let index = 0; index < SCENARIO_THRESHOLD; index += 1) {
    rounds.push([server('server-a', [])])
  }
  // 再补一帧缺失：offline 需要「下一帧」才会被快照观察到。
  rounds.push([server('server-a', [])])
  rounds.push([server('server-b', [client('Alice', 'AAA')])])
  return rounds
}

interface RunResult {
  snapshots: Array<{ state: string; matches: unknown; lastSeenAt: string | null; lastChangedAt: string | null }>
  historyCalls: unknown[][]
  notificationsCalls: unknown[][]
}

async function runScenario(engine: 'legacy' | 'shadow' | 'pure' | undefined): Promise<RunResult> {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(T0))
  const database = new AppDatabase(':memory:')
  try {
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const rounds = scenarioRounds()
    // 覆盖范围必须显式给：reportedKeys 是「这一帧看过的服务器」，
    // 缺了它 Presence 会按「覆盖不足」处理（最保守），三态序列就不再是既有语义。
    let lastServers: ServerInfo[] = []
    const getServers = vi.fn(async () => {
      const next = rounds.shift()
      if (next !== undefined) {
        lastServers = next
      }
      const reportedKeys = lastServers.map((entry) => entry.address)
      return {
        servers: lastServers,
        total: lastServers.length,
        updatedAt: T0,
        source: 'official' as const,
        complete: true,
        reportedKeys,
        reportedCount: reportedKeys.length
      }
    })
    const history = { record: vi.fn() }
    const notifications = { create: vi.fn() }
    const service = new PresenceService(
      { getServers } as never,
      { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
      history as never,
      notifications as never,
      database,
      makeSettings(engine) as never
    )

    const snapshots: RunResult['snapshots'] = []
    for (let round = 0; round < SCENARIO_ROUNDS; round += 1) {
      const snapshot = await service.refresh()
      const entry = snapshot.watched[0]
      snapshots.push({
        state: entry.state,
        matches: entry.matches,
        lastSeenAt: entry.lastSeenAt,
        lastChangedAt: entry.lastChangedAt
      })
    }

    return {
      snapshots,
      historyCalls: history.record.mock.calls as unknown[][],
      notificationsCalls: notifications.create.mock.calls as unknown[][]
    }
  } finally {
    database.close()
    vi.useRealTimers()
  }
}

describe('presence 接线：legacy 模式行为零变化', () => {
  it('legacy 模式与「未设置该字段」（接线前）产出完全一致', async () => {
    const baseline = await runScenario(undefined)
    const explicit = await runScenario('legacy')

    expect(explicit.snapshots).toEqual(baseline.snapshots)
    expect(explicit.historyCalls).toEqual(baseline.historyCalls)
    expect(explicit.notificationsCalls).toEqual(baseline.notificationsCalls)
    // 关键：默认配置下纯引擎根本没被调用，旁路开销为零。
    expect(reduceMock).not.toHaveBeenCalled()
  })

  it('legacy 模式下的状态序列符合既有语义（在线 → 离线 → 换服上线）', async () => {
    const result = await runScenario('legacy')
    // 期望序列按阈值推导，不写死轮数：
    //   前 SCENARIO_THRESHOLD+1 帧仍 online（2 帧在线 + 阈值-1 帧去抖期内），
    //   下一帧达阈值转 offline，再下一帧保持 offline，最后一帧换服回来变 online。
    expect(result.snapshots.map((entry) => entry.state)).toEqual([
      ...Array(SCENARIO_THRESHOLD + 1).fill('online'),
      'offline',
      'offline',
      'online'
    ])
    // 历史类型：
    //   ① 首轮观测到 Alice 在线 → 会话新开 → online（好友动态要有内容）；
    //   ② 达阈值 → offline；
    //   ③ 换服回来 → online（从 offline 回到 online 就是一次新的在线周期）。
    const historyTypes = result.historyCalls.map((call) => (call[0] as { type: string }).type)
    expect(historyTypes).toEqual(['online', 'offline', 'online'])
    const notificationTypes = result.notificationsCalls.map(
      (call) => (call[0] as { type: string }).type
    )
    expect(notificationTypes).toEqual(['presence-offline', 'presence-online'])
  })
})

describe('presence 接线：shadow 模式只旁路对比', () => {
  it('新引擎被调用，但不改变输出快照与副作用', async () => {
    const baseline = await runScenario('legacy')
    reduceMock.mockClear()

    const shadow = await runScenario('shadow')

    expect(reduceMock).toHaveBeenCalledTimes(SCENARIO_ROUNDS)
    expect(shadow.snapshots).toEqual(baseline.snapshots)
    expect(shadow.historyCalls).toEqual(baseline.historyCalls)
    expect(shadow.notificationsCalls).toEqual(baseline.notificationsCalls)
  })

  it('shadow 模式下 reducePresence 收到的是 legacy 同款 missThreshold', async () => {
    await runScenario('shadow')
    // presenceRefreshSeconds = 5 → missThresholdFor(5000) = 36（窗口 180s，180000/5000=36）。
    // 断言的是「两个引擎拿到**同一个**阈值」，数值本身随窗口推导，不是写死的常量。
    const expected = missThresholdFor(5000)
    expect(expected).toBe(36)
    for (const call of reduceMock.mock.calls) {
      expect(call[3]).toBe(expected)
    }
    // 版本号严格单调（逻辑时钟，从 1 起）。
    expect(reduceMock.mock.calls.map((call) => call[2].version)).toEqual(
      Array.from({ length: SCENARIO_ROUNDS }, (_, index) => index + 1)
    )
    // 身份标识走 legacy-watch-<playerId>。
    expect(reduceMock.mock.calls[0][1]).toEqual([
      { identityId: 'legacy-watch-1', name: 'Alice', clan: 'AAA', serverKey: 'server-a' }
    ])
  })
})

describe('presence 接线：pure 模式由新引擎驱动', () => {
  it('pure 模式下状态序列与 legacy 一致（等价性证据）', async () => {
    const legacy = await runScenario('legacy')
    reduceMock.mockClear()
    const pure = await runScenario('pure')

    expect(reduceMock).toHaveBeenCalledTimes(SCENARIO_ROUNDS)
    expect(pure.snapshots.map((entry) => entry.state)).toEqual(
      legacy.snapshots.map((entry) => entry.state)
    )
    expect(pure.historyCalls).toEqual(legacy.historyCalls)
    expect(pure.notificationsCalls).toEqual(legacy.notificationsCalls)
  })

  it('server-change 的 previous 保留「从哪来」（与 legacy 逐字对齐）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(T0))
    const database = new AppDatabase(':memory:')
    try {
      seedWatchPlayer(database, 1, 'Alice', 'AAA')
      const addresses = ['server-a', 'server-b']
      const service = new PresenceService(
        {
          getServers: async () => ({
            servers: [server(addresses.shift() ?? 'server-b', [client('Alice', 'AAA')])],
            total: 1,
            updatedAt: T0,
            source: 'official' as const,
            complete: true
          })
        } as never,
        { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
        { record: vi.fn() } as never,
        { create: vi.fn() } as never,
        database,
        makeSettings('pure') as never
      )

      await service.refresh()
      await service.refresh()

      const rows = database.all<{ ended_at: string | null; server_address: string }>(
        'SELECT ended_at, server_address FROM player_sessions ORDER BY id'
      )
      // 旧会话被收尾、新会话打开：说明 server-change 走的是同一条副作用路径。
      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({ server_address: 'server-a' })
      expect(rows[0]?.ended_at).not.toBeNull()
      expect(rows[1]).toMatchObject({ ended_at: null, server_address: 'server-b' })
    } finally {
      database.close()
      vi.useRealTimers()
    }
  })

  it('转移完全取自 reducePresence 的返回值（构造转移即被采纳）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(T0))
    const database = new AppDatabase(':memory:')
    try {
      seedWatchPlayer(database, 1, 'Alice', 'AAA')
      const rounds: ServerInfo[][] = [[server('server-a', [client('Alice', 'AAA')])], []]
      const getServers = vi.fn(async () => ({
        servers: rounds.shift() ?? [],
        total: 1,
        updatedAt: T0,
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
        makeSettings('pure') as never
      )

      // 第一轮正常跑真实现（建立基线）。
      // 注意：基线轮**会**写一条 online 历史（会话新开 → 好友动态要有内容），
      // 但不应产生任何**状态转移**相关的历史。这里只断言后者。
      await service.refresh()
      expect(history.record).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'offline' })
      )
      history.record.mockClear()

      // 第二轮用「伪造的 offline 转移」替换引擎输出：legacy 这一轮本来什么都不产出。
      reduceMock.mockImplementationOnce(
        (prev, observations, meta, threshold): ReduceResult => {
          const state = realReduce(prev, observations, meta, threshold).state
          return {
            state,
            transitions: [
              {
                identityId: 'legacy-watch-1',
                name: 'Alice',
                type: 'offline',
                serverKey: 'server-a',
                previousServerKey: 'server-a',
                fromPhase: 'online',
                toPhase: 'offline'
              }
            ]
          }
        }
      )
      await service.refresh()

      expect(history.record).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'offline', playerName: 'Alice', playerId: 1 })
      )
    } finally {
      database.close()
      vi.useRealTimers()
    }
  })

  it('pure 模式的快照字段与 legacy 同形（matches / lastSeenAt 都有值）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(T0))
    const database = new AppDatabase(':memory:')
    try {
      seedWatchPlayer(database, 1, 'Alice', 'AAA')
      const service = new PresenceService(
        {
          getServers: async () => ({
            servers: [server('server-a', [client('Alice', 'AAA')])],
            total: 1,
            updatedAt: T0,
            source: 'official' as const,
            complete: true
          })
        } as never,
        { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
        { record: vi.fn() } as never,
        { create: vi.fn() } as never,
        database,
        makeSettings('pure') as never
      )

      const snapshot = await service.refresh()
      const entry = snapshot.watched[0]
      expect(entry).toMatchObject({ playerId: 1, name: 'Alice', clan: 'AAA', state: 'online' })
      expect(entry.matches).toHaveLength(1)
      expect(entry.matches[0]).toMatchObject({ name: 'Alice', serverAddress: 'server-a' })
      expect(entry.lastSeenAt).toBe(T0)
      expect(entry.lastChangedAt).toBe(T0)
      // self 侧仍由 legacy selfTracker 提供，pure 模式不得顺手改它。
      expect(snapshot.self).toBeNull()
    } finally {
      database.close()
      vi.useRealTimers()
    }
  })
})

describe('presence 接线：diffTransitions 语义对比', () => {
  it('完全一致（含多次相同类型）返回空数组', () => {
    const legacy = [
      { playerId: 1, type: 'online' },
      { playerId: 1, type: 'online' },
      { playerId: 2, type: 'offline' }
    ]
    const pure = [
      { identityId: 'legacy-watch-1', type: 'online' },
      { identityId: 'legacy-watch-2', type: 'offline' }
    ]
    expect(diffTransitions(legacy, pure)).toEqual([])
  })

  it('同一身份类型不同：两边各报一条', () => {
    const diffs = diffTransitions(
      [{ playerId: 1, type: 'online' }],
      [{ identityId: 'legacy-watch-1', type: 'server-change' }]
    )
    expect(diffs).toEqual([
      { identityId: 'legacy-watch-1', legacyType: 'online', pureType: null },
      { identityId: 'legacy-watch-1', legacyType: null, pureType: 'server-change' }
    ])
  })

  it('单边缺失：legacy 有 pure 无 / pure 有 legacy 无', () => {
    expect(diffTransitions([{ playerId: 3, type: 'offline' }], [])).toEqual([
      { identityId: 'legacy-watch-3', legacyType: 'offline', pureType: null }
    ])
    expect(
      diffTransitions([], [{ identityId: 'legacy-watch-4', type: 'unknown' }])
    ).toEqual([{ identityId: 'legacy-watch-4', legacyType: null, pureType: 'unknown' }])
  })

  it('非 legacy 前缀的 identity（未来 resolver 的 uuid）只报 pure 一侧', () => {
    const diffs = diffTransitions([], [{ identityId: '5f2a-uuid', type: 'online' }])
    expect(diffs).toEqual([{ identityId: '5f2a-uuid', legacyType: null, pureType: 'online' }])
  })

  it('输入不会被修改', () => {
    const legacy = [{ playerId: 1, type: 'online' }]
    const pure = [{ identityId: 'legacy-watch-1', type: 'online' }]
    const legacyCopy = structuredClone(legacy)
    const pureCopy = structuredClone(pure)
    diffTransitions(legacy, pure)
    expect(legacy).toEqual(legacyCopy)
    expect(pure).toEqual(pureCopy)
  })
})

describe('presence 接线：标识映射', () => {
  it('toIdentityId 产出 backfill 的 id 形态', () => {
    expect(toIdentityId(1)).toBe('legacy-watch-1')
    expect(toIdentityId(0)).toBe('legacy-watch-0')
    expect(toIdentityId(987654)).toBe('legacy-watch-987654')
  })

  it('toPlayerId(toIdentityId(x)) === x 往返成立', () => {
    for (const playerId of [0, 1, 7, 42, 12345, 999999999]) {
      expect(toPlayerId(toIdentityId(playerId))).toBe(playerId)
    }
  })

  it('非 legacy 前缀 / 畸形输入返回 null', () => {
    expect(toPlayerId('5f2a-uuid')).toBeNull()
    expect(toPlayerId('legacy-watch-')).toBeNull()
    expect(toPlayerId('legacy-watch-abc')).toBeNull()
    expect(toPlayerId('legacy-watch-1x')).toBeNull()
    expect(toPlayerId('other-watch-1')).toBeNull()
    expect(toPlayerId('')).toBeNull()
  })
})

describe('presence 接线：三模式切换', () => {
  it('legacy → shadow → pure → legacy 连续切换不崩，且每次都有合法快照', async () => {
    const database = new AppDatabase(':memory:')
    try {
      seedWatchPlayer(database, 1, 'Alice', 'AAA')
      let mode: 'legacy' | 'shadow' | 'pure' | undefined = 'legacy'
      const rounds: ServerInfo[][] = [
        [server('server-a', [client('Alice', 'AAA')])],
        [server('server-a', [client('Alice', 'AAA')])],
        [server('server-a', [client('Alice', 'AAA')])],
        [server('server-a', [client('Alice', 'AAA')])]
      ]
      const service = new PresenceService(
        {
          getServers: async () => ({
            servers: rounds.shift() ?? [],
            total: 1,
            updatedAt: T0,
            source: 'official' as const,
            complete: true
          })
        } as never,
        { list: async () => [watchPlayer(1, 'Alice', 'AAA')] } as never,
        { record: vi.fn() } as never,
        { create: vi.fn() } as never,
        database,
        {
          get: () => ({
            identity: { playerName: '', clan: '', source: 'manual' as const },
            renameBlacklist: [],
            presenceRefreshSeconds: 5,
            ...(mode === undefined ? {} : { presenceEngine: mode })
          })
        } as never
      )

      for (const next of ['legacy', 'shadow', 'pure', 'legacy'] as const) {
        mode = next
        const snapshot = await service.refresh()
        expect(snapshot.watched).toHaveLength(1)
        expect(['online', 'unknown', 'offline']).toContain(snapshot.watched[0].state)
      }

      const diagnostics = service.engineDiagnostics(1)
      // 切回 legacy 时 PresenceTracker 从未被重置，状态保持连续 —— 这是「一键回滚」的前提。
      expect(diagnostics.legacy).toBe('online')
      expect(diagnostics.mode).toBe('legacy')
      // 纯引擎在切回 legacy 时被清空（legacy 下它不跑），因此回到哨兵态 EMPTY_STATE。
      expect(diagnostics.pure).toBe('unknown')
      expect(diagnostics.pureVersion).toBe(0)
    } finally {
      database.close()
    }
  })
})

describe('presence 接线：设置项默认值', () => {
  it('DEFAULT_SETTINGS.presenceEngine 是 legacy', () => {
    expect(DEFAULT_SETTINGS.presenceEngine).toBe('legacy')
  })

  it('normalizeSettings 补默认值并拒绝非法值', () => {
    expect(normalizeSettings({}).presenceEngine).toBe('legacy')
    expect(normalizeSettings({ presenceEngine: 'shadow' }).presenceEngine).toBe('shadow')
    expect(normalizeSettings({ presenceEngine: 'pure' }).presenceEngine).toBe('pure')
    expect(normalizeSettings({ presenceEngine: 'LEGACY' }).presenceEngine).toBe('legacy')
    expect(normalizeSettings({ presenceEngine: 'nonsense' }).presenceEngine).toBe('legacy')
    expect(normalizeSettings({ presenceEngine: 42 }).presenceEngine).toBe('legacy')
  })

  it('IPC 补丁接受三态枚举，拒绝越界值', () => {
    for (const engine of ['legacy', 'shadow', 'pure'] as const) {
      expect(presenceEngineSchema.parse(engine)).toBe(engine)
      expect(settingsPatchSchema.parse({ presenceEngine: engine }).presenceEngine).toBe(engine)
    }
    expect(() => presenceEngineSchema.parse('hybrid')).toThrow()
    expect(() => settingsPatchSchema.parse({ presenceEngine: 'hybrid' })).toThrow()
  })
})

describe('presence 接线：已知的引擎级语义差异（不进产品路径）', () => {
  /**
   * 这条差异只存在于分片快照（complete = false）下：
   *   legacy —— 第 1 个缺失轮不产出任何转移，要等 misses >= threshold 才判 unknown；
   *   pure   —— 第 1 个缺失轮就产出 unknown（设计文档第三节「表第 1 行」）。
   *
   * 当前 performRefresh 里 complete 恒为 true（全量拉取），因此产品路径上不触发；
   * 一旦 M2 引入分片模式，这里会立刻在 shadow 日志里变成 CONFLICT，属于必须提前知道的事。
   */
  it('complete=false 且上次所在 server 未覆盖时：legacy 第 1 轮静默，pure 立刻 unknown', () => {
    const observations = [
      { playerId: 1, name: 'Alice', clan: 'AAA', matches: [] as never[] }
    ]
    const shard = { complete: false, servers: new Set(['server-x']) }

    const legacyTracker = new PresenceTracker()
    legacyTracker.apply(
      [
        {
          playerId: 1,
          name: 'Alice',
          clan: 'AAA',
          matches: [
            {
              name: 'Alice',
              clan: 'AAA',
              serverAddress: 'server-a',
              serverName: 'server-a',
              serverLocation: '',
              map: 'Linear',
              gameType: 'DDraceNetwork',
              score: 0,
              team: 0,
              afk: false,
              skin: null
            }
          ]
        }
      ],
      new Date(T0),
      3
    )
    const legacyFirstMiss = legacyTracker.apply(observations, new Date(T0), 3, shard)
    expect(legacyFirstMiss).toEqual([])

    const pureObservations: PureObservation[] = [
      { identityId: 'legacy-watch-1', name: 'Alice', clan: 'AAA', serverKey: 'server-a' }
    ]
    const meta: SnapshotMeta = { version: 1, complete: false, coveredKeys: new Set(['server-x']) }
    const seeded = realReduce(EMPTY_STATE, pureObservations, { ...meta, version: 1 }, 3)
    const pureFirstMiss = realReduce(seeded.state, [], { ...meta, version: 2 }, 3)
    expect(pureFirstMiss.transitions.map((transition) => transition.type)).toEqual(['unknown'])
  })

  /**
   * unknown 的「收敛时机」是第二条差异，且它也会在 complete 翻转的序列里露头：
   *   legacy —— 只保证「拿到全量快照那一轮」收敛，收敛后才发 offline；
   *   pure   —— unknown 状态下只要 complete=true 就立刻收敛，不等 missCount。
   *
   * 两者的产物（一条 offline 转移）语义相同，差异在轮次而不在结论，因此不构成丢数据。
   * 本节把它钉成用例，是为了让 M2 上线分片模式时，日志里的 CONFLICT 能被立刻归档。
   */
  it('complete 从 false 翻到 true 时，两侧都会收敛出 offline（轮次可能不同）', () => {
    const realObservation = (serverKey: string | null): PureObservation[] =>
      serverKey === null ? [] : [
        { identityId: 'legacy-watch-1', name: 'Alice', clan: 'AAA', serverKey }
      ]
    const meta = (version: number, complete: boolean): SnapshotMeta => ({
      version,
      complete,
      ...(complete ? {} : { coveredKeys: new Set(['server-x']) })
    })

    const seeded = realReduce(EMPTY_STATE, realObservation('server-a'), meta(1, true), 3)
    expect(seeded.state.items.get('legacy-watch-1')?.phase).toBe('online')

    // 分片快照看不到 server-a → unknown
    const sharded = realReduce(seeded.state, [], meta(2, false), 3)
    expect(sharded.transitions.map((t) => t.type)).toEqual(['unknown'])

    // 回到全量快照 → 收敛出 offline（不再重复通知）
    const converged = realReduce(sharded.state, [], meta(3, true), 3)
    expect(converged.transitions).toHaveLength(1)
    expect(converged.transitions[0]).toMatchObject({ type: 'offline', fromPhase: 'unknown' })
  })
})
