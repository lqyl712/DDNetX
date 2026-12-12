/**
 * 覆盖度回归测试：**「没观测到」绝不能被判成「离线」**。
 *
 * ── 实测事实（2026-12-11，真实 master1.ddnet.org 数据） ──────────────
 *
 *   - servers.json 共 1433 台，**info.clients 字段全部存在**：
 *     290 台非空、1143 台是空数组，**没有一台缺这个字段**；
 *   - 但**空数组 ≠ 明确没人**。对照实验（2 秒轮询 20 轮 + UDP 直查）：
 *     转移组（上一轮非空、这一轮变空）31 台有响应中 **14 台实际有人（45.2%）**；
 *     对照组（连续两轮都为空）28 台中仅 1 台（3.6%）。12.5 倍差异说明
 *     「刚变空」的空列表至少一半是过期数据或 master 查询失败；
 *   - 45 轮 × 4 秒跟踪 1440 台：202 台出现过空列表，空窗 P90 = 116 秒、最长 164 秒；
 *   - 单台服务器的 clients 列表刷新周期是几十秒级。
 *
 * 结论：
 *   R1「覆盖度断裂」在当前官方数据源上**实际影响被高估** ——
 *   clientsReported 恒为 true、reportedKeys.length === 1433，complete 仍然恒为 true。
 *   **当前假离线的真实主因是 R2**：本地去抖窗口（15s）短于上游单服 clients 的
 *   刷新周期（几十秒级）——玩家还在，只是那一帧的列表还没刷新。
 *   该窗口已在 2026-12-11 上调到 180s（见 presence-core.ts）。
 *
 * 那本文件在测什么？测的是**契约的防御能力**，不是「当前数据源会缺字段」：
 *   - reportedKeys 接线正确：判离线只依据「这一帧真的看过哪些服务器」；
 *   - 缺字段的数据源（未来 / 镜像 / 0.7）不会把「未知」误判成「离线」。
 * 下文的 fixture 里有缺 clients 字段的场景 —— 那是**合成**的防御性用例，
 * 真实 master 数据目前不会出现；它的价值是保证接线正确，不是复现线上问题。
 */
import { describe, expect, it, vi } from 'vitest'
import type { PresenceMatch, PresenceSnapshot, ServerClient, ServerInfo, WatchPlayer } from '../../shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import { PresenceProjector, PresenceService, PresenceTracker } from '../../src-electron/services/Presence'

const T0 = '2026-01-01T00:00:00.000Z'

function client(name: string, clan = ''): ServerClient {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: null }
}

/**
 * 造一台服务器。clientsReported 默认 true：绝大多数用例关心的是「报了但没人」，
 * 只有需要表达「数据源根本没报这台」时才传 false。
 */
function server(address: string, clients: ServerClient[], clientsReported = true): ServerInfo {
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
    playerCount: clients.filter((entry) => entry.isPlayer).length,
    clients,
    clientsReported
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

function watchPlayer(id: number, name: string, clan = ''): WatchPlayer {
  return {
    id, name, clan, category: '', note: '', enabled: true, starred: false,
    starGroup: '', source: 'manual', createdAt: T0, updatedAt: T0
  }
}

function seedWatchPlayer(database: AppDatabase, id: number, name: string, clan: string): void {
  database.run(
    `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 1, 'manual', ?, ?)`,
    id, name, clan, T0, T0
  );
}

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    get: () => ({
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [],
      // 5s 刷新 → missThresholdFor(5000) = 36（窗口 2026-12-11 从 15s 上调到 180s）。
      // 覆盖度用例关心的是「判不判 offline」，所以必须补足到阈值轮数才测得到边界。
      presenceRefreshSeconds: 5,
      ...overrides
    })
  };
}

/** 造一个按轮次返回固定覆盖范围的 fake api。 */
function makeApi(rounds: Array<{ servers: ServerInfo[]; complete?: boolean; reportedKeys?: string[]; reportedCount?: number }>) {
  const queue = [...rounds];
  // 队列耗尽后**重复最后一轮**：去抖窗口 180s 需要 36 轮稳态，
  // 逐轮写进数组不现实；回落到空列表会改变被测语义（complete 会跟着变 false）。
  let last: (typeof rounds)[number] = { servers: [] };
  return {
    getServers: vi.fn(async () => {
      const next = queue.shift();
      if (next !== undefined) {
        last = next;
      }
      const round = last;
      return {
        servers: round.servers,
        total: round.servers.length,
        updatedAt: T0,
        source: 'official' as const,
        complete: round.complete ?? true,
        reportedKeys: round.reportedKeys ?? [],
        reportedCount: round.reportedCount ?? 0
      };
    })
  };
}

/**
 * 连续刷新到「足以跨过离线去抖阈值」的轮数。
 *
 * 去抖窗口 2026-12-11 从 15s 上调到 180s，5s 刷新 → 需要 36 次连续缺失。
 * 用例里写死 4 轮已经跨不过阈值，会一律停在 online 而测不到被测行为。
 */
const MISS_ROUNDS = 36 + 1;

function makeService(api: { getServers: unknown }, database: AppDatabase, watch: WatchPlayer[]) {
  const history = { record: vi.fn() };
  const notifications = { create: vi.fn() };
  const service = new PresenceService(
    api as never,
    { list: async () => watch } as never,
    history as never,
    notifications as never,
    database,
    makeSettings() as never
  );
  return { service, history, notifications };
}

describe('Presence 覆盖度：没观测到 ≠ 离线', () => {
  /**
   * 核心回归用例 1：数据源只报告了两台不相干的服务器，被关注玩家不在任何服务器上。
   *
   * 期望 unknown（「我不知道」），而不是 offline（「他不在」）。
   *
   * ⚠️ 这是**合成**场景，不是当前线上形态：真实 master 的 servers.json
   * 里 1433 台全都带 clients，覆盖集合不会像这里一样只含两台无关服务器。
   * 本用例守的是**契约与接线**：判定必须依据「这一帧看过哪些服务器」，
   * 而不是依据「列表取全了没有」。旧实现把 complete 当覆盖度（且它恒为 true），
   * 一旦数据源真的只回一部分服务器，就会立刻产出假离线。
   */
  it('玩家不在任何服务器上，且覆盖范围不含其上次所在服务器 → unknown 而非 offline', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const api = makeApi([
      { servers: [server('server-a', [client('Alice', 'AAA')])], reportedKeys: ['server-a'], reportedCount: 1 },
      { servers: [server('a:1', []), server('b:2', [])], reportedKeys: ['a:1', 'b:2'], reportedCount: 2 }
    ]);
    const { service, history, notifications } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    await service.refresh();
    const states: string[] = [];
    for (let round = 0; round < MISS_ROUNDS; round += 1) {
      const snapshot = await service.refresh();
      states.push(snapshot.watched[0].state);
    }

    // 关键断言：全程没有 offline。
    expect(states).not.toContain('offline');
    expect(states[states.length - 1]).toBe('unknown');
    // 也不许写离线历史 / 发离线通知 —— unknown 不是事实变化。
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }));
    expect(notifications.create).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'presence-offline' }));
    database.close();
  });

  /**
   * 核心回归用例 2：reportedKeys **包含**该玩家上次所在的服务器，
   * 且该玩家不在它的 clients 里 —— 这时才可以判 offline。
   *
   * 这是「分片模式下唯一能安全判离线的情形」：那台服务器这一帧确实被看过了。
   */
  it('reportedKeys 覆盖了上次所在服务器且玩家不在其中 → offline', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const api = makeApi([
      { servers: [server('server-a', [client('Alice', 'AAA')])], reportedKeys: ['server-a'], reportedCount: 1 },
      { servers: [server('server-a', [])], reportedKeys: ['server-a'], reportedCount: 1 }
    ]);
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    await service.refresh();
    let snapshot = await service.refresh();
    for (let round = 0; round < MISS_ROUNDS; round += 1) {
      snapshot = await service.refresh();
    }

    expect(snapshot.watched[0].state).toBe('offline');
    expect(history.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }));
    database.close();
  });

  /**
   * 分页完整（complete=true）但一台 clients 都没报 —— 最危险的一种组合。
   *
   * 旧实现只看 complete，这里会直接判 offline；现在 reportedCount=0 会把它压回 unknown。
   * 同样是**合成**的防御性场景：当前官方数据源 reportedCount 恒等于服务器总数。
   */
  it('complete=true 但 reportedCount=0 时仍然只能 unknown', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const api = makeApi([
      { servers: [server('server-a', [client('Alice', 'AAA')])], reportedKeys: ['server-a'], reportedCount: 1 },
      { servers: [], complete: true, reportedKeys: [], reportedCount: 0 }
    ]);
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    await service.refresh();
    let snapshot = await service.refresh();
    for (let round = 0; round < MISS_ROUNDS; round += 1) {
      snapshot = await service.refresh();
    }

    expect(snapshot.complete).toBe(false);
    expect(snapshot.watched[0].state).toBe('unknown');
    expect(snapshot.reportedServers).toBe(0);
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }));
    database.close();
  });

  /**
   * 分页不完整（有过滤/分页截断）但 reportedKeys 覆盖了玩家所在服务器 —— 仍可判 offline。
   *
   * 这正是新语义带来的**能力**：旧实现 complete=false 就一律不判离线，
   * 白白丢掉了「这台服务器我看过了」这条确凿信息。
   */
  it('complete=false 但 reportedKeys 覆盖了该玩家上次所在服务器 → 仍可判 offline', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const api = makeApi([
      { servers: [server('server-a', [client('Alice', 'AAA')])], reportedKeys: ['server-a'], reportedCount: 1 },
      { servers: [server('server-a', [])], complete: false, reportedKeys: ['server-a'], reportedCount: 1 }
    ]);
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    await service.refresh();
    let snapshot = await service.refresh();
    for (let round = 0; round < MISS_ROUNDS; round += 1) {
      snapshot = await service.refresh();
    }

    expect(snapshot.complete).toBe(false);
    expect(snapshot.watched[0].state).toBe('offline');
    expect(history.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }));
    database.close();
  });

  /** 快照要带采集健康度：unknown 到底是不是覆盖不足造成的，必须能直接看出来。 */
  it('快照带 reportedServers / unknownCount 两个可观测字段', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');
    const api = makeApi([
      { servers: [server('a:1', []), server('b:2', [])], reportedKeys: ['a:1', 'b:2'], reportedCount: 2 }
    ]);
    const { service } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB')
    ]);

    const snapshot = await service.refresh();
    expect(snapshot.reportedServers).toBe(2);
    expect(snapshot.unknownCount).toBe(2);
    database.close();
  });

  /**
   * 数据源没给 reportedKeys / reportedCount（老缓存、老 fake）时必须按**不完整**处理。
   * 缺失字段当成「覆盖完整」会立刻复活假离线 bug。
   */
  it('数据源缺 reportedKeys / reportedCount 时按覆盖不足处理', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    let round = 0;
    const api = {
      getServers: vi.fn(async () => {
        round += 1;
        return {
          servers: round === 1 ? [server('server-a', [client('Alice', 'AAA')])] : [],
          total: 1,
          updatedAt: T0,
          source: 'official' as const,
          complete: true
          // 故意不带 reportedKeys / reportedCount
        };
      })
    };
    const { service, history } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    await service.refresh();
    let snapshot = await service.refresh();
    for (let index = 0; index < MISS_ROUNDS; index += 1) {
      snapshot = await service.refresh();
    }

    expect(snapshot.complete).toBe(false);
    expect(snapshot.watched[0].state).toBe('unknown');
    expect(history.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'offline' }));
    database.close();
  });
});

describe('Presence 采集健康度：reportedServers / unknownCount', () => {
  /**
   * 这两个字段是后续排障的**唯一入口**，必须用测试钉住。
   *
   * 排障读法：reportedServers 很小而 unknownCount 很大 → 数据源覆盖不足；
   * 两者都健康却仍有一堆 unknown → 判定逻辑本身有问题。
   * 注意：当前官方数据源上 reportedServers 恒等于服务器总数（见 contracts.ts），
   * 所以真正有诊断价值的是 unknownCount。
   */
  it('reportedServers 等于数据源本轮的 reportedCount，unknownCount 是 unknown 的关注玩家数', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');
    seedWatchPlayer(database, 3, 'Carol', 'CCC');

    const reportedKeys = ['a:1', 'b:2', 'c:3', 'd:4', 'e:5'];
    const api = makeApi([
      { servers: reportedKeys.map((key) => server(key, [])), reportedKeys, reportedCount: reportedKeys.length }
    ]);
    const { service } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB'),
      watchPlayer(3, 'Carol', 'CCC')
    ]);

    const snapshot = await service.refresh();

    // reportedServers 必须逐字等于数据源的 reportedCount —— 它是透传值，不是另算的。
    expect(snapshot.reportedServers).toBe(5);
    expect(api.getServers).toHaveBeenCalledTimes(1);
    expect(snapshot.unknownCount).toBe(3);
    expect(snapshot.watched.filter((entry) => entry.state === 'unknown')).toHaveLength(3);
    database.close();
  });

  it('unknownCount 只数 unknown，不把 online / offline 算进去', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');

    const api = makeApi([
      {
        servers: [server('server-a', [client('Alice', 'AAA')]), server('server-b', [])],
        reportedKeys: ['server-a', 'server-b'],
        reportedCount: 2
      }
    ]);
    const { service } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB')
    ]);

    const snapshot = await service.refresh();
    expect(snapshot.watched.find((entry) => entry.playerId === 1)?.state).toBe('online');
    expect(snapshot.watched.find((entry) => entry.playerId === 2)?.state).toBe('unknown');
    expect(snapshot.reportedServers).toBe(2);
    expect(snapshot.unknownCount).toBe(1);
    database.close();
  });

  it('覆盖不足时 reportedServers 如实反映 0，而不是沿用上一轮的数字', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const api = makeApi([
      { servers: [server('server-a', [])], reportedKeys: ['server-a'], reportedCount: 1 },
      { servers: [], reportedKeys: [], reportedCount: 0 }
    ]);
    const { service } = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);

    const first = await service.refresh();
    expect(first.reportedServers).toBe(1);

    const second = await service.refresh();
    expect(second.reportedServers).toBe(0);
    expect(second.complete).toBe(false);
    expect(second.unknownCount).toBe(1);
    expect(second.watched[0].state).toBe('unknown');
    database.close();
  });
});

describe('legacy 与 pure 的 coveredKeys 语义必须一致', () => {
  /**
   * 覆盖集合一旦给出，它就是「这一帧看过哪些服务器」的唯一事实来源，**与 complete 无关**。
   * 两个引擎必须用同一条规则：看过且不在 → offline；没看过 → unknown。
   * 如果只改一个引擎，presenceEngine 开关就会变成「换个开关换套语义」。
   */
  const observations = [
    { playerId: 1, name: 'Alice', clan: 'AAA', matches: [match('Alice', 'AAA', 'server-a')] }
  ];

  function projectorFor(mode: 'legacy' | 'pure'): PresenceProjector {
    const projector = new PresenceProjector();
    projector.resolveEngineMode({ presenceEngine: mode } as never);
    return projector;
  }

  /** 跑两轮：第一轮建立基线，第二轮喂空观测看怎么判缺失。返回最终状态。 */
  function stateAfterMissing(
    mode: 'legacy' | 'pure',
    coverage: { complete: boolean; servers?: ReadonlySet<string> }
  ): string {
    const tracker = new PresenceTracker();
    const projector = projectorFor(mode);
    let snapshot: PresenceSnapshot | null = null;
    // 阈值 1：第一次缺失就立刻判定，避免去抖掩盖语义差异。
    const threshold = 1;

    for (let round = 0; round < 2; round += 1) {
      const roundObservations = round === 0 ? observations : [{ ...observations[0], matches: [] }];
      const legacyTransitions = tracker.apply(roundObservations, new Date(T0), threshold, coverage);
      const projected = projector.project({
        observations: roundObservations,
        legacyTransitions,
        legacySnapshot: tracker.snapshot([watchPlayer(1, 'Alice', 'AAA')], 'official', new Date(T0), coverage.complete),
        coverage,
        missThreshold: threshold,
        now: new Date(T0)
      });
      snapshot = projected.snapshot;
    }
    return snapshot?.watched[0]?.state ?? 'unknown';
  }

  it('complete=true 但覆盖集合明确不含该 server：两个引擎都判 unknown', () => {
    const coverage = { complete: true, servers: new Set(['server-x', 'server-y']) };
    expect(stateAfterMissing('legacy', coverage)).toBe('unknown');
    expect(stateAfterMissing('pure', coverage)).toBe('unknown');
  });

  it('complete=true 且覆盖集合包含该 server：两个引擎都判 offline', () => {
    const coverage = { complete: true, servers: new Set(['server-a', 'server-b']) };
    expect(stateAfterMissing('legacy', coverage)).toBe('offline');
    expect(stateAfterMissing('pure', coverage)).toBe('offline');
  });

  it('complete=false 且覆盖集合不含该 server：两个引擎都判 unknown', () => {
    const coverage = { complete: false, servers: new Set(['server-x']) };
    expect(stateAfterMissing('legacy', coverage)).toBe('unknown');
    expect(stateAfterMissing('pure', coverage)).toBe('unknown');
  });

  /**
   * 这条曾经是「已知差异」（pure 判 unknown），现已与 legacy 对齐。
   * 理由：complete=false 只表示「分页/过滤导致这一帧没取全」，不表示这些服务器没被看过；
   * coveredKeys 明确含该 server 时，那台服的 clients 这一帧确实被看到了，
   * 玩家不在里面 → offline 是有证据的结论。判 unknown 是丢弃正面证据。
   */
  it('complete=false 但覆盖集合包含该 server：两个引擎都判 offline', () => {
    const coverage = { complete: false, servers: new Set(['server-a']) };
    expect(stateAfterMissing('legacy', coverage)).toBe('offline');
    expect(stateAfterMissing('pure', coverage)).toBe('offline');
  });

  it('没有任何覆盖集合时：complete=true → offline，complete=false → unknown（两引擎一致）', () => {
    expect(stateAfterMissing('legacy', { complete: true })).toBe('offline');
    expect(stateAfterMissing('pure', { complete: true })).toBe('offline');
    expect(stateAfterMissing('legacy', { complete: false })).toBe('unknown');
    expect(stateAfterMissing('pure', { complete: false })).toBe('unknown');
  });
});