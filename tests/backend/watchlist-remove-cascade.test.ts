/**
 * 关注被删除后的级联崩溃回归（P1）。
 *
 * 真实崩溃路径（机制已确认）：
 *   1. 关注玩家 A 在线 → player_sessions 里有一行未结束的会话；
 *   2. 用户删除 A → watch_players 行删除，player_sessions 级联删除；
 *   3. 但 PresenceTracker.states 里**仍留着 A**（没人通知它）；
 *   4. 下一轮 apply 仍为 A 产出 offline 转移 → sideEffects.record →
 *      history.record 用已删除的 player_id 插 presence_events；
 *   5. PRAGMA foreign_keys = ON → 外键约束失败 → 异常冒出 → **整轮刷新失败**。
 *
 * 两层修复，本文件两层都覆盖：
 *   - PresenceTracker.forget / PresenceSideEffects.forget 的单元行为；
 *   - PresenceService.forgetPlayer 之后「再刷新不抛异常、不残留插入」的端到端行为。
 */
import { describe, expect, it, vi } from 'vitest'
import type { PresenceMatch, ServerClient, ServerInfo, WatchPlayer } from '../../shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import { HistoryService } from '../../src-electron/services/History'
import { NotificationService } from '../../src-electron/services/Notifications'
import { PresenceService, PresenceSideEffects, PresenceTracker } from '../../src-electron/services/Presence'

const T0 = '2026-01-01T00:00:00.000Z'

function client(name: string, clan = ''): ServerClient {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: null };
}

function server(address: string, clients: ServerClient[]): ServerInfo {
  return {
    address, addresses: [address], name: address, location: '', gameType: 'DDraceNetwork',
    version: '', map: 'Linear', mapSha256: '', maxPlayers: 64, maxClients: 64,
    passworded: false, requiresLogin: false,
    playerCount: clients.filter((entry) => entry.isPlayer).length,
    clients, clientsReported: true
  };
}

function match(name: string, clan: string, serverAddress: string): PresenceMatch {
  return {
    name, clan, serverAddress, serverName: serverAddress, serverLocation: '',
    map: 'Linear', gameType: 'DDraceNetwork', score: 0, team: 0, afk: false, skin: null
  };
}

function watchPlayer(id: number, name: string, clan = ''): WatchPlayer {
  return {
    id, name, clan, category: '', note: '', enabled: true, starred: false,
    starGroup: '', source: 'manual', createdAt: T0, updatedAt: T0
  };
}

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    get: () => ({
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [], presenceRefreshSeconds: 5, historyRetentionDays: 30,
      ...overrides
    })
  };
}

/**
 * 真正把关注玩家写进 watch_players。
 *
 * 外键是真的（ON DELETE CASCADE / SET NULL），所以「只用一个内存数组假装 watchlist」
 * 会让 openSession 的插入直接撞外键——那样测出来的就不是本文件想验证的路径了。
 */
function seedWatchPlayer(database: AppDatabase, id: number, name: string, clan: string): void {
  database.run(
    `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 1, 'manual', ?, ?)`,
    id, name, clan, T0, T0
  );
}

describe('PresenceTracker.forget', () => {
  it('只清掉指定玩家，其它玩家的状态与「最后已知」都保留', () => {
    const tracker = new PresenceTracker();
    tracker.apply(
      [
        { playerId: 1, name: 'Alice', clan: 'AAA', matches: [match('Alice', 'AAA', 'server-a')] },
        { playerId: 2, name: 'Bob', clan: 'BBB', matches: [match('Bob', 'BBB', 'server-b')] }
      ],
      new Date(T0)
    );

    expect(tracker.phaseOf(1)).toBe('online');
    expect(tracker.phaseOf(2)).toBe('online');
    expect(tracker.forget(1)).toBe(true);
    // 被忘掉的回到 unknown（等价于「从未见过」），另一个不受影响。
    expect(tracker.phaseOf(1)).toBe('unknown');
    expect(tracker.phaseOf(2)).toBe('online');
    expect(tracker.currentMatch(2)?.serverAddress).toBe('server-b');
  });

  it('忘记之后不再为它产出任何转移（这正是崩溃的源头）', () => {
    const tracker = new PresenceTracker();
    tracker.apply([{ playerId: 1, name: 'Alice', clan: 'AAA', matches: [match('Alice', 'AAA', 'server-a')] }], new Date(T0));

    tracker.forget(1);
    // 阈值 1：若状态还在，这里必然产出 offline 转移 → 后续写库炸外键。
    const transitions = tracker.apply([], new Date(), 1, { complete: true });
    expect(transitions).toEqual([]);
  });

  it('忘记不存在的玩家返回 false，且不影响任何状态', () => {
    const tracker = new PresenceTracker();
    tracker.apply([{ playerId: 1, name: 'Alice', clan: 'AAA', matches: [match('Alice', 'AAA', 'server-a')] }], new Date(T0));
    expect(tracker.forget(99)).toBe(false);
    expect(tracker.phaseOf(1)).toBe('online');
  });
});

describe('PresenceSideEffects.forget', () => {
  it('清掉单个玩家的「会话已打开」登记', () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const sideEffects = new PresenceSideEffects(
      database,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never
    );
    sideEffects.openSession(1, 'server-a', 'server-a', 'Linear', 'DDraceNetwork');
    expect(sideEffects.openSessionIds()).toContain(1);

    sideEffects.forget(1);
    expect(sideEffects.openSessionIds()).not.toContain(1);
    database.close();
  });

  it('只动内存集合，不对数据库发写操作（避免撞上外键约束）', () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const sideEffects = new PresenceSideEffects(
      database,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never
    );
    sideEffects.openSession(1, 'server-a', 'server-a', 'Linear', 'DDraceNetwork');
    const before = database.all<{ id: number }>('SELECT id FROM player_sessions');

    sideEffects.forget(1);

    const after = database.all<{ id: number }>('SELECT id FROM player_sessions');
    expect(after).toHaveLength(before.length);
    database.close();
  });
});

describe('删除关注后的端到端级联（P1 崩溃路径）', () => {
  /**
   * 完整复现并验证修复：真实 AppDatabase + 真实 HistoryService（外键是真实的），
   * 只把 api / watchlist 换成可控的 fake。
   */
  it('watchlist 删除 + forgetPlayer 之后刷新不再抛异常，且不残留该 player_id 的事件', async () => {
    const database = new AppDatabase(':memory:');
    // 外键必须真的开着，否则这条用例就测不出任何东西。
    database.run('PRAGMA foreign_keys = ON');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');

    const watchlistRows = [watchPlayer(1, 'Alice', 'AAA'), watchPlayer(2, 'Bob', 'BBB')];
    let round = 0;
    const api = {
      getServers: vi.fn(async () => {
        round += 1;
        // 第 1 轮两人都在线；之后 Alice 被删除，Bob 还在。
        const servers = round === 1
          ? [server('server-a', [client('Alice', 'AAA')]), server('server-b', [client('Bob', 'BBB')])]
          : [server('server-b', [client('Bob', 'BBB')])];
        const reportedKeys = servers.map((entry) => entry.address);
        return {
          servers, total: servers.length, updatedAt: T0, source: 'official' as const,
          complete: true, reportedKeys, reportedCount: reportedKeys.length
        };
      })
    };

    const history = new HistoryService(database, makeSettings() as never);
    const notifications = new NotificationService(database, makeSettings() as never);
    const service = new PresenceService(
      api as never,
      { list: async () => watchlistRows } as never,
      history,
      notifications,
      database,
      makeSettings() as never
    );

    // 第 1 轮：Alice 上线，player_sessions 落一行。
    const first = await service.refresh();
    expect(first.watched.find((entry) => entry.playerId === 1)?.state).toBe('online');
    expect(database.all('SELECT id FROM player_sessions')).toHaveLength(2);

    // 模拟 watchlist.remove(1)：先删行（player_sessions 级联删除），再忘状态。
    database.run('DELETE FROM watch_players WHERE id = 1');
    watchlistRows.splice(0, 1);
    service.forgetPlayer(1);

    // 后续轮次：若状态没被忘掉，这里必然产出 offline 转移并撞外键。
    await expect(
      (async () => {
        for (let index = 0; index < 3; index += 1) {
          await service.refresh();
        }
      })()
    ).resolves.toBeUndefined();

    // 已删除的 player_id 不得留下任何事件（外键约束 + forget 双重保证）。
    const events = database.all<{ player_id: number | null }>('SELECT player_id FROM presence_events');
    expect(events.some((row) => row.player_id === 1)).toBe(false);

    // Bob 仍在关注且仍在线，说明「忘记一个」没有连累其他人。
    const last = await service.refresh();
    expect(last.watched.map((entry) => entry.playerId)).toEqual([2]);
    expect(last.watched[0].state).toBe('online');
    database.close();
  });

  it('单条副作用失败被隔离：history.record 抛错不会中断整轮刷新', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');
    const watchlistRows = [watchPlayer(1, 'Alice', 'AAA'), watchPlayer(2, 'Bob', 'BBB')];

    // 第 1 轮两人都不在线，第 2 轮两人都上线 —— 这样第 2 轮才真的产出 online 转移。
    let call = 0;
    const api = {
      getServers: vi.fn(async () => {
        call += 1;
        const servers = call === 1
          ? []
          : [server('server-a', [client('Alice', 'AAA')]), server('server-b', [client('Bob', 'BBB')])];
        return {
          servers, total: servers.length, updatedAt: T0, source: 'official' as const,
          complete: true, reportedKeys: ['server-a', 'server-b'], reportedCount: 2
        };
      })
    };
    // 第一条历史写入就炸（模拟外键约束失败），第二条照常。
    let calls = 0;
    const history = {
      record: vi.fn(() => {
        calls += 1;
        if (calls === 1) {
          throw new Error('FOREIGN KEY constraint failed');
        }
        return {};
      })
    };
    const service = new PresenceService(
      api as never,
      { list: async () => watchlistRows } as never,
      history as never,
      { create: vi.fn() } as never,
      database,
      makeSettings() as never
    );

    // 第 1 轮只建立基线。
    await service.refresh();
    // 第 2 轮才会产出 online 转移；第 1 条历史写入故意抛外键错。
    const snapshot = await service.refresh();
    // 整轮没有抛异常，两名玩家都被正常判定。
    expect(snapshot.watched.map((entry) => entry.state)).toEqual(['online', 'online']);
    // 两条都尝试过：第一条失败被隔离，第二条照常执行。
    expect(history.record).toHaveBeenCalledTimes(2);
    database.close();
  });

  it('forgetPlayer 同时从当前快照里摘掉该玩家', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    const watchlistRows = [watchPlayer(1, 'Alice', 'AAA')];
    const api = {
      getServers: vi.fn(async () => ({
        servers: [server('server-a', [client('Alice', 'AAA')])],
        total: 1, updatedAt: T0, source: 'official' as const, complete: true,
        reportedKeys: ['server-a'], reportedCount: 1
      }))
    };
    const service = new PresenceService(
      api as never,
      { list: async () => watchlistRows } as never,
      { record: vi.fn() } as never,
      { create: vi.fn() } as never,
      database,
      makeSettings() as never
    );

    await service.refresh();
    service.forgetPlayer(1);
    // snapshot() 不重新刷新时返回缓存快照；已删除的玩家不能还挂在里面。
    const cached = await service.snapshot();
    expect(cached.watched.some((entry) => entry.playerId === 1)).toBe(false);
    database.close();
  });
});