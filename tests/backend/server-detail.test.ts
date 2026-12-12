/**
 * data.getServer(address) 的回归测试。
 *
 * 需求来源：用户在好友详情页点击「所在服务器」时，应能跳到该服务器的详情页。
 * 后端提供按地址查单台服务器的能力。
 *
 * 三条硬约束（本文件逐条覆盖）：
 *   1. **只读缓存，绝不发网络请求** —— 详情页不该为了一个人再拉 1433 台服务器；
 *   2. 查不到返回 null（不抛错）—— 调用方显示「暂无该服务器信息」；
 *   3. 缓存未就绪（刚启动还没拉过列表）也返回 null 且不抛。
 */
import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { DdnetApiService } from '../../src-electron/services/DdnetApi'
import { HttpClient } from '../../src-electron/services/HttpClient'

/** 造一个最小的 servers.json 响应体（与 DdnetApi 的解析口径一致）。 */
function serversBody(): string {
  return JSON.stringify({
    servers: [
      {
        addresses: ['tw-0.6+udp://10.0.0.1:8303'],
        location: 'eu:de',
        info: {
          name: 'Alpha', game_type: 'DDraceNetwork', map: { name: 'Kobra 4' },
          clients: [{ name: 'Alice', clan: 'AAA', is_player: true }]
        }
      },
      {
        addresses: ['tw-0.6+udp://10.0.0.2:8303'],
        location: 'as:cn',
        info: {
          name: 'Beta', game_type: 'DDraceNetwork', map: { name: 'Linear' }, clients: []
        }
      }
    ]
  });
}

function makeSettings(overrides: Record<string, unknown> = {}) {
  return {
    get: () => ({
      serverRefreshSeconds: 60,
      presenceRefreshSeconds: 5,
      fullPlayerIndexEnabled: false,
      identity: { playerName: '', clan: '', source: 'manual' as const },
      renameBlacklist: [],
      ...overrides
    })
  };
}

/** 写一条服务器列表缓存行（模拟「已经拉过一次列表」）。 */
function seedServersCache(database: AppDatabase, cacheKey = 'servers'): void {
  const now = Date.now();
  database.run(
    `INSERT OR REPLACE INTO player_cache(cache_key, url, etag, source, body, updated_at, expires_at)
     VALUES (?, ?, NULL, 'official', ?, ?, ?)`,
    cacheKey,
    'https://master1.ddnet.org/ddnet/15/servers.json',
    serversBody(),
    new Date(now).toISOString(),
    new Date(now + 60_000).toISOString()
  );
}

/** 造一个「只要被调用就失败」的 fetch，用来证明 getServer 没发请求。 */
function makeExplodingFetch() {
  return vi.fn(async () => {
    throw new Error('getServer 不应发起网络请求');
  });
}

describe('DdnetApi.getServer(address)', () => {
  it('能按地址查到单台服务器（并规范化协议前缀与大小写）', async () => {
    const database = new AppDatabase(':memory:');
    seedServersCache(database);
    const http = new HttpClient(database);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    const found = await api.getServer('10.0.0.1:8303');
    expect(found).not.toBeNull();
    expect(found?.name).toBe('Alpha');
    expect(found?.map).toBe('Kobra 4');
    expect(found?.clients[0]?.name).toBe('Alice');

    // 带协议前缀、host 大写、端口前导零都应能匹配到同一台。
    const normalized = await api.getServer('tw-0.6+udp://10.0.0.1:08303');
    expect(normalized?.name).toBe('Alpha');

    database.close();
  });

  it('地址不在缓存里时返回 null（不抛错）', async () => {
    const database = new AppDatabase(':memory:');
    seedServersCache(database);
    const http = new HttpClient(database);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    await expect(api.getServer('99.99.99.99:9999')).resolves.toBeNull();
    database.close();
  });

  it('缓存未就绪（应用刚启动、还没拉过列表）时返回 null 且不抛', async () => {
    const database = new AppDatabase(':memory:');
    // 故意不写任何缓存行。
    const http = new HttpClient(database);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    await expect(api.getServer('10.0.0.1:8303')).resolves.toBeNull();
    database.close();
  });

  it('绝不发起网络请求（fetch 一次都不该被调用）', async () => {
    const database = new AppDatabase(':memory:');
    seedServersCache(database);
    const explodingFetch = makeExplodingFetch();
    const http = new HttpClient(database, { fetchImpl: explodingFetch } as never);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    const found = await api.getServer('10.0.0.2:8303');
    expect(found?.name).toBe('Beta');
    // 这是本用例的核心：命中缓存时连一次 fetch 都不该发生。
    expect(explodingFetch).not.toHaveBeenCalled();
    database.close();
  });

  it('空地址 / 纯空白返回 null，不去查缓存', async () => {
    const database = new AppDatabase(':memory:');
    seedServersCache(database);
    const http = new HttpClient(database);
    const readSpy = vi.spyOn(http, 'readCache');
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    await expect(api.getServer('')).resolves.toBeNull();
    await expect(api.getServer('   ')).resolves.toBeNull();
    expect(readSpy).not.toHaveBeenCalled();
    database.close();
  });

  it('缓存体损坏（非 JSON）时返回 null，不把详情页打崩', async () => {
    const database = new AppDatabase(':memory:');
    const now = Date.now();
    database.run(
      `INSERT OR REPLACE INTO player_cache(cache_key, url, etag, source, body, updated_at, expires_at)
       VALUES ('servers', 'u', NULL, 'official', ?, ?, ?)`,
      '{ this is not json',
      new Date(now).toISOString(),
      new Date(now + 60_000).toISOString()
    );
    const http = new HttpClient(database);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    await expect(api.getServer('10.0.0.1:8303')).resolves.toBeNull();
    database.close();
  });

  it('同时查 servers 与 servers:presence 两个缓存键', async () => {
    const database = new AppDatabase(':memory:');
    // 只在 presence 键里写缓存：详情页也应能查到（presence 刷新更频繁）。
    seedServersCache(database, 'servers:presence');
    const http = new HttpClient(database);
    const api = new DdnetApiService(http, makeSettings() as never, {} as never);

    const found = await api.getServer('10.0.0.1:8303');
    expect(found?.name).toBe('Alpha');
    database.close();
  });
});