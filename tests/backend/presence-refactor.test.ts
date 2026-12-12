/**
 * W1 Presence 拆解的回归测试。
 *
 * 覆盖三件本轮修复/拆分的具体行为：
 *   1. complete=false 时 PresenceService 绝不产出 offline 转移（假离线 bug 的护栏）；
 *   2. force 在 in-flight 期间被调用时，最终结果来自 force 请求（不被非 force 吞掉）；
 *   3. 拆出来的 RenameDetector / PresenceProjector 各自的单元行为。
 */
import { describe, expect, it, vi } from 'vitest'
import type { PresenceMatch, ServerInfo, WatchPlayer } from '../../shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import {
  PresenceProjector,
  PresenceRefreshScheduler,
  PresenceService,
  PresenceTracker,
  RenameDetector,
  buildClientIndex,
  detectRename,
  hasStrongRenameSignal,
  isBlacklisted,
  missThresholdFor,
  sameSkin
} from '../../src-electron/services/Presence'

const T0 = '2026-01-01T00:00:00.000Z'

function client(name: string, clan: string, extra: Partial<ServerInfo['clients'][number]> = {}): ServerInfo['clients'][number] {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: null, ...extra }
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

function match(name: string, clan: string, serverAddress: string): PresenceMatch {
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

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    get: () => ({
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [],
      presenceRefreshSeconds: 5,
      ...overrides
    })
  }
}

/**
 * 造一个「按轮次返回固定服务器列表」的 api mock。
 *
 * 覆盖范围（reportedKeys）**始终**取自本轮返回的服务器地址：
 * 这些用例验证的是「覆盖到/没覆盖到」，而不是「数据源有没有报 clients」。
 * 不显式给 reportedKeys 时 Presence 会按「覆盖不足」处理（最保守）。
 *
 * 队列耗尽后**重复最后一轮**，而不是返回空列表：
 * 去抖窗口 180s 后达阈值需要 36 次缺失，用例不可能逐轮写 36 遍；
 * 回落空列表会把场景从「server-x 报了空」变成「什么都没看」，改变被测语义。
 */
function makeApi(rounds: ServerInfo[][], complete: boolean | boolean[] = true) {
  const flags = Array.isArray(complete) ? [...complete] : null
  let lastServers: ServerInfo[] = []
  let lastFlag = true
  return {
    getServers: vi.fn(async () => {
      const next = rounds.shift()
      if (next !== undefined) {
        lastServers = next
      }
      const flag = flags ? flags.shift() : undefined
      if (flag !== undefined) {
        lastFlag = flag
      } else if (!flags && typeof complete === 'boolean') {
        lastFlag = complete
      }
      const reportedKeys = lastServers.map((entry) => entry.address)
      return {
        servers: lastServers,
        total: lastServers.length,
        updatedAt: T0,
        source: 'official' as const,
        complete: lastFlag,
        reportedKeys,
        reportedCount: reportedKeys.length
      }
    })
  }
}

function makeService(
  api: { getServers: unknown },
  database: AppDatabase,
  watch: WatchPlayer[],
  settings: Record<string, unknown> = {}
) {
  const history = { record: vi.fn() }
  const notifications = { create: vi.fn() }
  const service = new PresenceService(
    api as never,
    { list: async () => watch } as never,
    history as never,
    notifications as never,
    database,
    makeSettings(settings) as never
  )
  return { service, history, notifications }
}

/* ------------------------------------------------------------------ */
/* 1. complete=false 不得产出 offline                                    */
/* ------------------------------------------------------------------ */

describe('complete 字段驱动三态（假离线护栏）', () => {
  it('complete=false 且玩家上次所在服务器未被覆盖时，PresenceService 只产出 unknown', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const api = makeApi(
      [
        [server('server-a', [client('Alice', 'AAA')])],
        [server('server-x', [])],
        [server('server-x', [])],
        [server('server-x', [])],
        [server('server-x', [])]
      ],
      // 首轮全量建立基线，之后三轮分片且不覆盖 server-a。
      [true, false, false, false, false]
    )
    const { service, history, notifications } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')])

    await service.refresh()
    // presenceRefreshSeconds=5 → missThresholdFor(5000)=36（窗口 180s，180000/5000=36）。
    // 按实际阈值循环，不写死轮数：断言「前 threshold-1 轮仍 online、第 threshold 轮起 unknown」。
    const threshold = missThresholdFor(5000)
    expect(threshold).toBe(36)
    const seen: string[] = []
    for (let round = 0; round < threshold + 1; round += 1) {
      const snapshot = await service.refresh()
      seen.push(snapshot.watched[0].state)
      expect(snapshot.complete).toBe(false)
    }

    // 关键断言是**全程没有 offline**：去抖期内保持 online，达阈值后转 unknown。
    expect(seen.slice(0, threshold - 1)).toEqual(Array(threshold - 1).fill('online'))
    expect(seen.slice(threshold - 1)).toEqual(['unknown', 'unknown'])
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    expect(notifications.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'presence-offline' })
    )
    database.close()
  })

  it('complete 从 false 翻回 true 后才收敛出 offline', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')

    // 用阶段驱动的 fake：前 threshold 轮是「分片且不含 server-a」的稳态，
    // 之后切到「complete=true 且覆盖 server-a」的收敛态。
    // 不能用固定队列：窗口 180s → 稳态需要 36 轮，逐轮写进数组不现实。
    const threshold = missThresholdFor(5000)
    let calls = 0
    const api = {
      getServers: vi.fn(async () => {
        calls += 1
        // 第 1 轮：建立「Alice 在 server-a」的基线。
        if (calls === 1) {
          return {
            servers: [server('server-a', [client('Alice', 'AAA')])],
            total: 1,
            updatedAt: T0,
            source: 'official' as const,
            complete: true,
            reportedKeys: ['server-a'],
            reportedCount: 1
          }
        }
        // 分片稳态：分页不完整，且覆盖集合不含 server-a → 只能 unknown。
        if (calls <= threshold + 1) {
          return {
            servers: [server('server-x', [])],
            total: 1,
            updatedAt: T0,
            source: 'official' as const,
            complete: false,
            reportedKeys: ['server-x'],
            reportedCount: 1
          }
        }
        // 收敛态：complete=true 且确实覆盖 server-a（看过了，人不在）→ offline。
        return {
          servers: [server('server-a', [])],
          total: 1,
          updatedAt: T0,
          source: 'official' as const,
          complete: true,
          reportedKeys: ['server-a'],
          reportedCount: 1
        }
      })
    }
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')])

    // 基线 + threshold 轮分片稳态：全程不得出现 offline。
    await service.refresh()
    for (let round = 0; round < threshold; round += 1) {
      const snapshot = await service.refresh()
      expect(snapshot.watched[0].state).not.toBe('offline')
    }
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))

    // 收敛轮：complete=true 且覆盖集合含 server-a → 收敛为 offline。
    const converged = await service.refresh()
    expect(converged.complete).toBe(true)
    expect(converged.watched[0].state).toBe('offline')
    expect(history.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    database.close()
  })

  it('complete=true 时同样的缺失仍然判 offline（行为不变）', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    const api = makeApi([
      [server('server-a', [client('Alice', 'AAA')])],
      // 「server-a 报了空列表」= 看过且不在；「一台服都没有」= 什么都没看（unknown）。
      [server('server-a', [])],
      [server('server-a', [])],
      [server('server-a', [])]
    ])
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')])

    // 窗口 180s → 需 36 次连续缺失（180000/5000）。首轮建基线，之后补足阈值轮数。
    const threshold = missThresholdFor(5000)
    expect(threshold).toBe(36)
    await service.refresh()
    for (let round = 0; round < threshold; round += 1) {
      await service.refresh()
    }
    const snapshot = await service.refresh()

    expect(snapshot.complete).toBe(true)
    expect(snapshot.watched[0].state).toBe('offline')
    expect(history.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    database.close()
  })

  it('数据源未给出 complete 字段时按「不完整」处理（最保守）', async () => {
    const database = new AppDatabase(':memory:')
    seedWatchPlayer(database, 1, 'Alice', 'AAA')
    let round = 0
    const api = {
      getServers: vi.fn(async () => {
        round += 1
        return {
          servers: round === 1 ? [server('server-a', [client('Alice', 'AAA')])] : [],
          total: 1,
          updatedAt: T0,
          source: 'official' as const
          // 故意不带 complete：模拟老数据源 / 老缓存
        }
      })
    }
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')])

    // 窗口 180s → 需 36 次连续缺失才可能判离线；轮数必须够，否则测不到边界。
    const threshold = missThresholdFor(5000)
    await service.refresh()
    for (let index = 0; index < threshold + 1; index += 1) {
      await service.refresh()
    }
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }))
    database.close()
  })
})

/* ------------------------------------------------------------------ */
/* 2. force 语义                                                         */
/* ------------------------------------------------------------------ */

describe('PresenceRefreshScheduler 的 force 语义', () => {
  /** 可控 runner：手工决定每次调用何时 resolve，用于精确构造 in-flight 窗口。 */
  function makeRunner() {
    const calls: Array<{ force: boolean; resolve: (value: { marker: string }) => void }> = []
    const runner = vi.fn(
      (options: { force: boolean }) =>
        new Promise<never>((resolve) => {
          calls.push({
            force: options.force,
            resolve: resolve as never
          })
        })
    )
    return { runner: runner as never, calls }
  }

  it('非 force 在 in-flight 期间复用同一个请求（单飞）', async () => {
    const { runner, calls } = makeRunner()
    const scheduler = new PresenceRefreshScheduler(runner as never)

    const first = scheduler.refresh()
    const second = scheduler.refresh()
    expect(calls).toHaveLength(1)
    calls[0].resolve({ marker: 'first' } as never)

    await expect(first).resolves.toEqual({ marker: 'first' })
    await expect(second).resolves.toEqual({ marker: 'first' })
    expect(calls).toHaveLength(1)
  })

  it('force 在非 force in-flight 期间被调用：等前一个结束后再跑一次 force，返回 force 的结果', async () => {
    const { runner, calls } = makeRunner()
    const scheduler = new PresenceRefreshScheduler(runner as never)

    const background = scheduler.refresh()
    expect(calls).toHaveLength(1)
    expect(calls[0].force).toBe(false)

    // 用户此时点了刷新：绝不能复用上面那个会命中 TTL 缓存的请求。
    const forced = scheduler.refresh({ force: true })
    expect(calls).toHaveLength(1)

    // 后台请求结束 → 排队的 force 请求发起。
    calls[0].resolve({ marker: 'stale-cache' } as never)
    await background
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].force).toBe(true)

    calls[1].resolve({ marker: 'fresh' } as never)
    await expect(forced).resolves.toEqual({ marker: 'fresh' })
  })

  it('force 在 force in-flight 期间被调用时复用该请求（已经绕过缓存，不重复拉取）', async () => {
    const { runner, calls } = makeRunner()
    const scheduler = new PresenceRefreshScheduler(runner as never)

    const first = scheduler.refresh({ force: true })
    const second = scheduler.refresh({ force: true })
    expect(calls).toHaveLength(1)
    expect(calls[0].force).toBe(true)

    calls[0].resolve({ marker: 'fresh' } as never)
    await expect(first).resolves.toEqual({ marker: 'fresh' })
    await expect(second).resolves.toEqual({ marker: 'fresh' })
    expect(calls).toHaveLength(1)
  })

  it('前一个请求失败不影响排队的 force（用户要的是再试一次）', async () => {
    const runner = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ marker: 'recovered' })
    const scheduler = new PresenceRefreshScheduler(runner as never)

    const background = scheduler.refresh()
    const forced = scheduler.refresh({ force: true })

    await expect(background).rejects.toThrow('offline')
    await expect(forced).resolves.toEqual({ marker: 'recovered' })
    expect(runner).toHaveBeenCalledTimes(2)
    expect((runner.mock.calls[1]?.[0] as { force: boolean }).force).toBe(true)
  })

  it('start 立即触发一次，stop 后不再触发', async () => {
    vi.useFakeTimers()
    try {
      const runner = vi.fn(async () => ({ marker: 'ok' }) as never)
      const scheduler = new PresenceRefreshScheduler(runner as never)
      scheduler.start(1000)
      expect(runner).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(2500)
      expect(runner).toHaveBeenCalledTimes(3)

      scheduler.stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(runner).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

/* ------------------------------------------------------------------ */
/* 3. RenameDetector 单元测试                                            */
/* ------------------------------------------------------------------ */

describe('RenameDetector 改名启发式', () => {
  it('同服务器指纹一致的唯一候选判定为改名，并写入别名缓存', () => {
    // servers 是完整列表（Alice 与 Bob 都在 server-a 上），index 是「Alice 已消失」后的索引，
    // 这正是生产里的形态：索引按当前名字组织，servers 供改名判定回溯上一轮那台服务器。
    const servers = [server('server-a', [client('Alice', 'AAA'), client('Bob', 'AAA')])]
    const detector = new RenameDetector()
    const index = buildClientIndex([server('server-a', [client('Bob', 'AAA')])])
    const watched = new Set(['alice'])
    const previous = match('Alice', 'AAA', 'server-a')

    const resolved = detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      servers,
      index,
      watched,
      [],
      previous
    )

    expect(resolved.rename).toEqual({ from: 'Alice', to: 'Bob' })
    expect(resolved.matches[0]).toMatchObject({ name: 'Bob', serverAddress: 'server-a' })
    expect(detector.aliasOf(1)).toEqual({ name: 'Bob', clan: 'AAA', serverAddress: 'server-a' })
  })

  it('别名身份仍在那台服务器上时保持命中（数据抖动不制造假离线）', () => {
    const detector = new RenameDetector()
    const servers = [server('server-a', [client('Bob', 'AAA')])]
    const index = buildClientIndex(servers)

    detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      servers,
      index,
      new Set(['alice']),
      [],
      match('Alice', 'AAA', 'server-a')
    )
    // 第二轮：servers 里只有 Bob（Alice 已消失），别名缓存应继续命中 Bob。
    const second = detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      servers,
      index,
      new Set(['alice']),
      [],
      match('Bob', 'AAA', 'server-a')
    )
    expect(second.matches[0]).toMatchObject({ name: 'Bob' })
    expect(second.rename).toBeNull()
  })

  it('原名重新命中时立刻清空别名缓存', () => {
    const detector = new RenameDetector()
    const servers = [server('server-a', [client('Bob', 'AAA')])]
    detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      servers,
      buildClientIndex(servers),
      new Set(['alice']),
      [],
      match('Alice', 'AAA', 'server-a')
    )
    expect(detector.aliasOf(1)).not.toBeNull()

    const back = [server('server-a', [client('Alice', 'AAA')])]
    detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      back,
      buildClientIndex(back),
      new Set(['alice']),
      [],
      null
    )
    expect(detector.aliasOf(1)).toBeNull()
  })

  it('别名身份换了服务器时清空缓存并交回 tracker（不在改名层猜）', () => {
    const detector = new RenameDetector()
    const first = [server('server-a', [client('Bob', 'AAA')])]
    detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      first,
      buildClientIndex(first),
      new Set(['alice']),
      [],
      match('Alice', 'AAA', 'server-a')
    )

    const moved = [server('server-b', [client('Bob', 'AAA')])]
    const resolved = detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      moved,
      buildClientIndex(moved),
      new Set(['alice']),
      [],
      match('Bob', 'AAA', 'server-a')
    )
    expect(resolved.matches).toEqual([])
    expect(resolved.rename).toBeNull()
    expect(detector.aliasOf(1)).toBeNull()
  })

  it('玩家索引佐证失败时不判定改名', () => {
    const detector = new RenameDetector()
    detector.setPlayerIndexLookup(() => false)
    const servers = [server('server-a', [client('Bob', 'AAA')])]
    const resolved = detector.resolve(
      watchPlayer(1, 'Alice', 'AAA'),
      servers,
      buildClientIndex(servers),
      new Set(['alice']),
      [],
      match('Alice', 'AAA', 'server-a')
    )
    expect(resolved.rename).toBeNull()
    expect(resolved.matches).toEqual([])
  })

  it('detectRename：同服务器两个同指纹候选 → 放弃（宁漏不误）', () => {
    const servers = [
      server('server-a', [client('Bob', 'AAA'), client('Carl', 'AAA')])
    ]
    expect(
      detectRename(match('Alice', 'AAA', 'server-a'), servers, new Set(['alice']), [])
    ).toBeNull()
  })

  it('detectRename：候选名在关注列表里时跳过（那是另一个被关注的人）', () => {
    const servers = [server('server-a', [client('Bob', 'AAA')])]
    expect(
      detectRename(match('Alice', 'AAA', 'server-a'), servers, new Set(['alice', 'bob']), [])
    ).toBeNull()
  })

  it('detectRename：上一轮服务器不在本轮列表里 → 无法判定', () => {
    const servers = [server('server-b', [client('Bob', 'AAA')])]
    expect(
      detectRename(match('Alice', 'AAA', 'server-a'), servers, new Set(['alice']), [])
    ).toBeNull()
  })

  it('hasStrongRenameSignal：空 clan + score 哨兵(-1) + 无皮肤 → 无强信号', () => {
    expect(
      hasStrongRenameSignal(match('Alice', '', 'server-a'), {
        ...client('Bob', ''),
        score: -1,
        team: 0,
        skin: null
      })
    ).toBe(false)
  })

  it('hasStrongRenameSignal：非空 clan / 非哨兵 score / 同名皮肤 任一成立即可', () => {
    expect(hasStrongRenameSignal(match('Alice', 'AAA', 's'), client('Bob', 'AAA'))).toBe(true)
    expect(
      hasStrongRenameSignal(
        { ...match('Alice', '', 's'), score: 120 },
        { ...client('Bob', ''), score: 120 }
      )
    ).toBe(true)
    const skin = { name: 'default', colorBody: 1, colorFeet: 2 }
    expect(
      hasStrongRenameSignal(
        { ...match('Alice', '', 's'), score: -1, skin },
        { ...client('Bob', ''), score: -1, skin }
      )
    ).toBe(true)
  })

  it('sameSkin：任一方无皮肤名视为不构成排除证据', () => {
    expect(sameSkin(null, { name: 'x' })).toBe(true)
    expect(sameSkin({ name: 'a' }, { name: 'a', colorBody: 1 })).toBe(false)
    expect(
      sameSkin({ name: 'a', colorBody: 1 }, { name: 'a', colorBody: 1 })
    ).toBe(true)
  })

  it('isBlacklisted 与黑名单语义一致', () => {
    const blacklist = [{ name: 'Axiom', clan: '' }]
    expect(isBlacklisted('axiom', '', blacklist)).toBe(true)
    expect(isBlacklisted('Axiom', 'X', blacklist)).toBe(true)
    expect(isBlacklisted('Other', '', blacklist)).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* 4. PresenceProjector 单元测试                                         */
/* ------------------------------------------------------------------ */

describe('PresenceProjector 双引擎适配', () => {
  const observations = [
    { playerId: 1, name: 'Alice', clan: 'AAA', matches: [match('Alice', 'AAA', 'server-a')] }
  ]

  function legacySnapshot(complete = true) {
    return new PresenceTracker().snapshot([watchPlayer(1, 'Alice', 'AAA')], 'official', new Date(T0), complete)
  }

  it('legacy 模式下原样透传 tracker 的转移与快照（纯引擎零调用）', () => {
    const projector = new PresenceProjector()
    expect(projector.resolveEngineMode({ presenceEngine: 'legacy' } as never)).toBe('legacy')

    const legacyTransitions = [
      {
        playerId: 1,
        name: 'Alice',
        type: 'online' as const,
        match: match('Alice', 'AAA', 'server-a'),
        previous: null,
        notify: true,
        changedAt: T0
      }
    ]
    const snapshot = legacySnapshot()
    const result = projector.project({
      observations,
      legacyTransitions,
      legacySnapshot: snapshot,
      coverage: { complete: true },
      missThreshold: 2,
      now: new Date(T0)
    })

    expect(result.transitions).toBe(legacyTransitions)
    expect(result.snapshot).toBe(snapshot)
    expect(projector.pureVersion).toBe(0)
  })

  it('pure 模式下由纯引擎产出转移，且快照的 complete 与覆盖范围一致', () => {
    const projector = new PresenceProjector()
    projector.resolveEngineMode({ presenceEngine: 'pure' } as never)

    const result = projector.project({
      observations,
      legacyTransitions: [],
      legacySnapshot: legacySnapshot(false),
      coverage: { complete: false },
      missThreshold: 2,
      now: new Date(T0)
    })

    expect(result.snapshot.complete).toBe(false)
    expect(result.snapshot.watched[0].state).toBe('online')
    expect(result.snapshot.watched[0].lastSeenAt).toBe(T0)
    expect(result.snapshot.watched[0].lastChangedAt).toBe(T0)
    expect(projector.pureVersion).toBe(1)
  })

  it('shadow 模式跑纯引擎但不接管输出', () => {
    const projector = new PresenceProjector()
    projector.resolveEngineMode({ presenceEngine: 'shadow' } as never)

    const legacyTransitions = [
      {
        playerId: 1,
        name: 'Alice',
        type: 'online' as const,
        match: match('Alice', 'AAA', 'server-a'),
        previous: null,
        notify: true,
        changedAt: T0
      }
    ]
    const snapshot = legacySnapshot()
    const result = projector.project({
      observations,
      legacyTransitions,
      legacySnapshot: snapshot,
      coverage: { complete: true },
      missThreshold: 2,
      now: new Date(T0)
    })

    expect(result.transitions).toBe(legacyTransitions)
    expect(result.snapshot).toBe(snapshot)
    // 纯引擎确实跑了。
    expect(projector.pureVersion).toBe(1)
  })

  it('模式切换时重置纯引擎（避免迁移瞬间的假离线），tracker 侧不受影响', () => {
    const projector = new PresenceProjector()
    projector.resolveEngineMode({ presenceEngine: 'pure' } as never)
    projector.project({
      observations,
      legacyTransitions: [],
      legacySnapshot: legacySnapshot(),
      coverage: { complete: true },
      missThreshold: 2,
      now: new Date(T0)
    })
    expect(projector.pureVersion).toBe(1)

    projector.resolveEngineMode({ presenceEngine: 'legacy' } as never)
    expect(projector.pureVersion).toBe(0)
    expect(projector.purePhaseOf(1)).toBe('unknown')
  })

  it('同一模式重复调用不重置（版本号继续单调递增）', () => {
    const projector = new PresenceProjector()
    projector.resolveEngineMode({ presenceEngine: 'pure' } as never)
    for (let index = 0; index < 3; index += 1) {
      projector.resolveEngineMode({ presenceEngine: 'pure' } as never)
      projector.project({
        observations,
        legacyTransitions: [],
        legacySnapshot: legacySnapshot(),
        coverage: { complete: true },
        missThreshold: 2,
        now: new Date(T0)
      })
    }
    expect(projector.pureVersion).toBe(3)
  })
})
