/**
 * 好友动态的「首屏有内容」回归（P1）。
 *
 * 缺陷现象（真实应用验证）：13 位好友在线，但首页一条事件都没有（historyTotal: 0）。
 * 结构性原因：
 *   1. PresenceSideEffects.record() 只在**状态转移**时写历史；
 *   2. 玩家第一次被观测到时，PresenceTracker 只建立基线、**不产生转移**；
 *   3. openSessionPlayerIds 在启动时由 refreshOpenSessions() 从 player_sessions 重建，
 *      所以「已经在线的玩家」永远不会再触发 online 转移。
 *   结果：好友连续在线几小时，动态里一条记录都没有。
 *
 * 修法：让「会话被新打开」（openSession 返回 true）成为写 online 历史的唯一触发点。
 * 它天然满足：不漏（首次观测即写）、不重复（已开着返回 false）、
 * 重启不刷屏（集合重建后不重写）。
 */
import { describe, expect, it, vi } from 'vitest'
import type { ServerClient, ServerInfo, WatchPlayer } from '../../shared/contracts'
import { AppDatabase } from '../../src-electron/services/Database'
import { PresenceService } from '../../src-electron/services/Presence'

const T0 = '2026-01-01T00:00:00.000Z'

function client(name: string, clan = ''): ServerClient {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: null };
}

function server(address: string, clients: ServerClient[], map = 'Linear'): ServerInfo {
  return {
    address, addresses: [address], name: address, location: '', gameType: 'DDraceNetwork',
    version: '', map, mapSha256: '', maxPlayers: 64, maxClients: 64,
    passworded: false, requiresLogin: false,
    playerCount: clients.filter((entry) => entry.isPlayer).length,
    clients, clientsReported: true
  };
}

function watchPlayer(id: number, name: string, clan = ''): WatchPlayer {
  return {
    id, name, clan, category: '', note: '', enabled: true, starred: false,
    starGroup: '', source: 'manual', createdAt: T0, updatedAt: T0
  };
}

function seedWatchPlayer(database: AppDatabase, id: number, name: string, clan: string): void {
  database.run(
    `INSERT INTO watch_players(id, name, clan, category, note, enabled, source, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 1, 'manual', ?, ?)`,
    id, name, clan, T0, T0
  );
}

function makeSettings() {
  return {
    get: () => ({
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [], presenceRefreshSeconds: 5
    })
  };
}

function makeService(api: { getServers: unknown }, database: AppDatabase, watch: WatchPlayer[]) {
  const history = { record: vi.fn() };
  const service = new PresenceService(
    api as never,
    { list: async () => watch } as never,
    history as never,
    { create: vi.fn() } as never,
    database,
    makeSettings() as never
  );
  return { service, history };
}

/** 造一个按轮次返回固定服务器列表的 fake。耗尽后重复最后一轮。 */
function makeApi(rounds: ServerInfo[][]) {
  const queue = [...rounds];
  let last: ServerInfo[] = [];
  return {
    getServers: vi.fn(async () => {
      const next = queue.shift();
      if (next !== undefined) {
        last = next;
      }
      const reportedKeys = last.map((entry) => entry.address);
      return {
        servers: last, total: last.length, updatedAt: T0, source: 'official' as const,
        complete: true, reportedKeys, reportedCount: reportedKeys.length
      };
    })
  };
}

describe('好友动态首屏：会话起点写 online', () => {
  /**
   * 场景 A：DB 为空（首次运行），第一轮 refresh 观测到 2 人在线。
   *
   * 修复前：tracker 只建立基线、不产生转移 → 0 条历史 → 首页空白。
   * 修复后：两条会话新开 → 两条 online，且都带地图名。
   */
  it('A. DB 为空时第一轮 refresh 为每位在线好友写一条 online（带地图名）', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');

    const api = makeApi([
      [
        server('server-a', [client('Alice', 'AAA')], 'Kobra 4'),
        server('server-b', [client('Bob', 'BBB')], 'Linear')
      ]
    ]);
    const { service, history } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB')
    ]);

    await service.refresh();

    expect(history.record).toHaveBeenCalledTimes(2);
    const calls = history.record.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(calls.every((entry) => entry.type === 'online')).toBe(true);
    // 首页要显示地图名：每条都必须带非空 map。
    expect(calls.every((entry) => typeof entry.map === 'string' && entry.map !== '')).toBe(true);
    const byName = new Map(calls.map((entry) => [entry.playerName, entry]));
    expect(byName.get('Alice')).toMatchObject({
      type: 'online', serverAddress: 'server-a', serverName: 'server-a', map: 'Kobra 4'
    });
    expect(byName.get('Bob')).toMatchObject({
      type: 'online', serverAddress: 'server-b', map: 'Linear'
    });
    database.close();
  });

  /**
   * 场景 B：紧接着再 refresh 两轮（同样 2 人在线、无状态变化）。
   *
   * 断言「不再写」：会话已经开着 → openSession 返回 false → 不写历史。
   * 这是防刷屏的关键：没有它，每 5 秒一轮就会给每位在线好友刷一条动态。
   */
  it('B. 稳态刷新两轮不重复写 online（会话已开着）', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');

    const api = makeApi([
      [
        server('server-a', [client('Alice', 'AAA')], 'Kobra 4'),
        server('server-b', [client('Bob', 'BBB')], 'Linear')
      ]
    ]);
    const { service, history } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB')
    ]);

    await service.refresh();
    expect(history.record).toHaveBeenCalledTimes(2);

    // 稳态：同样两轮，不应新增任何历史。
    await service.refresh();
    await service.refresh();
    expect(history.record).toHaveBeenCalledTimes(2);
    database.close();
  });

  /**
   * 场景 C：其中一人换服务器 → 恰好新增 1 条 server-change，且带新地图名。
   */
  it('C. 一人换服务器 → 恰好新增 1 条 server-change（带新地图名）', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');
    seedWatchPlayer(database, 2, 'Bob', 'BBB');

    const api = makeApi([
      [
        server('server-a', [client('Alice', 'AAA')], 'Kobra 4'),
        server('server-b', [client('Bob', 'BBB')], 'Linear')
      ],
      // Alice 换到 server-c（新地图），Bob 不动。
      [
        server('server-c', [client('Alice', 'AAA')], 'Multe'),
        server('server-b', [client('Bob', 'BBB')], 'Linear')
      ]
    ]);
    const { service, history } = makeService(api, database, [
      watchPlayer(1, 'Alice', 'AAA'),
      watchPlayer(2, 'Bob', 'BBB')
    ]);

    await service.refresh();
    expect(history.record).toHaveBeenCalledTimes(2);
    history.record.mockClear();

    await service.refresh();

    // 恰好 1 条：Alice 的 server-change。Bob 没变、也不该重复写 online。
    expect(history.record).toHaveBeenCalledTimes(1);
    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'server-change', playerName: 'Alice', serverAddress: 'server-c', map: 'Multe'
      })
    );
    database.close();
  });

  /**
   * 重启不刷屏：refreshOpenSessions() 从 player_sessions 重建集合后，
   * 已经在线的玩家不应被当成「新上线」再写一遍。
   */
  it('D. 模拟重启（会话集合从 DB 重建）后不重复写 online', async () => {
    const database = new AppDatabase(':memory:');
    seedWatchPlayer(database, 1, 'Alice', 'AAA');

    const api = makeApi([[server('server-a', [client('Alice', 'AAA')], 'Kobra 4')]]);
    const first = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);
    await first.service.refresh();
    expect(first.history.record).toHaveBeenCalledTimes(1);

    // 新建一个 PresenceService 实例（等价于重启）：
    // 它的 openSessionPlayerIds 在首轮 refresh 时由 refreshOpenSessions() 从 DB 重建，
    // player_sessions 里那一行还没结束 → 会话视为已开 → 不应再写 online。
    const second = makeService(api, database, [watchPlayer(1, 'Alice', 'AAA')]);
    await second.service.refresh();
    expect(second.history.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'online' })
    );
    database.close();
  });
});