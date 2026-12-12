/**
 * 日志管线的 join / leave / finish 落库与去重。
 *
 * 背景：此前只有 chat 落库，join / leave / finish 只做 stats.events += 1 就丢了。
 * 后果是「好友动态」只能靠 presence 轮询（几十秒级，还受 master 覆盖不足影响），
 * 而日志里其实有实时、准确的进服/离服事实。
 *
 * 本文件验证三件事：
 *   1. 三类事件都调用了 history.record，且 type 映射正确；
 *   2. 5 秒内重复的同一 (kind, name, serverKey) 只记一次；
 *   3. 日志管线自身的异常不外抛（history.record 抛错不能拖垮应用）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { ChatLogService } from '../../src-electron/services/ChatLog'
import { GameLogService, readClientVersion } from '../../src-electron/services/GameLogService'
import { AppPaths } from '../../src-electron/services/Paths'

let tmp: string
let ddnetDir: string
let db: AppDatabase
let chatLog: ChatLogService
let service: GameLogService | null = null

function makeSettings(configPath: string | null = null) {
  return {
    get: () => ({
      chatRetentionDays: 7, historyRetentionDays: 30,
      identity: { playerName: '', clan: '', source: 'manual' as const }
    }),
    getConfigPath: () => configPath
  };
}

function makePaths(userData: string) {
  const paths = new AppPaths({ rootDir: tmp, userDataPath: userData });
  vi.spyOn(paths, 'getDdnetDataDir').mockReturnValue(ddnetDir);
  return paths;
}

/** 造一个「只在内存里记账」的 HistoryService 替身。 */
function makeHistory() {
  return { record: vi.fn(() => ({ id: 1 })) };
}

function buildService(history?: { record: (...args: never[]) => unknown }) {
  return new GameLogService(
    { appDataDir: ddnetDir, useProcessProbe: false },
    chatLog,
    makePaths(path.join(tmp, 'userdata')),
    makeSettings() as never,
    history as never
  );
}

/** 写一个空日志文件并 attach，返回日志路径。 */
function attachWithLog(): string {
  const logDir = path.join(ddnetDir, 'ddnet-logs');
  mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'ddnet.log');
  writeFileSync(logFile, '', 'utf8');
  return logFile;
}

/**
 * 通过公开的 attach + tail 路径喂行太慢也不稳定，
 * 这里直接驱动私有 ingest：本文件测的是分类与落库，不是 tail 的轮询
 * （后者由 game-log-e2e.test.ts 覆盖）。
 */
function ingest(instance: GameLogService, lines: string[]): void {
  const internal = instance as unknown as { ingest: (batch: string[]) => void };
  internal.ingest(lines);
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-gamelog-events-'));
  ddnetDir = path.join(tmp, 'DDNet');
  mkdirSync(ddnetDir, { recursive: true });
  db = new AppDatabase(':memory:');
  chatLog = new ChatLogService(db, makeSettings() as never);
});

afterEach(() => {
  try {
    service?.stop();
  } catch {
    // 清理失败忽略
  }
  service = null;
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('join / leave / finish 落历史', () => {
  it('join 落成 online、leave 落成 offline', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    ingest(service, [
      "2026-12-11 20:37:49 I client: connecting to '118.25.11.154:8313'",
      "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game",
      "2026-12-11 20:39:02 I chat/server: *** 'Alice' has left the game"
    ]);

    expect(history.record).toHaveBeenCalledTimes(2);
    expect(history.record).toHaveBeenNthCalledWith(1,
      expect.objectContaining({
        playerName: 'Alice', type: 'online', serverAddress: '118.25.11.154:8313'
      })
    );
    expect(history.record).toHaveBeenNthCalledWith(2,
      expect.objectContaining({
        playerName: 'Alice', type: 'offline', serverAddress: '118.25.11.154:8313'
      })
    );
  });

  it('finish 落成 finish 历史并带 timeMs', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    ingest(service, [
      "2026-12-11 20:37:49 I client: connecting to '118.25.11.154:8313'",
      '2026-12-11 20:38:00 I broadcast: map changed to "Kobra 4"',
      "2026-12-11 20:38:30 I chat/server: *** 'Bob' finished in 01:23.45"
    ]);

    expect(history.record).toHaveBeenCalledWith(
      expect.objectContaining({
        playerName: 'Bob', type: 'finish', map: 'Kobra 4',
        payload: expect.objectContaining({ timeMs: 83_450 })
      })
    );
  });

  it('stats 增加 joins / leaves / finishes 三个计数', () => {
    attachWithLog();
    service = buildService(makeHistory());
    service.attach();

    ingest(service, [
      "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game",
      "2026-12-11 20:38:02 I chat/server: *** 'Bob' entered and joined the game",
      "2026-12-11 20:38:03 I chat/server: *** 'Alice' has left the game",
      "2026-12-11 20:38:04 I chat/server: *** 'Bob' finished in 00:10.00"
    ]);

    const { stats } = service.status();
    expect(stats.joins).toBe(2);
    expect(stats.leaves).toBe(1);
    expect(stats.finishes).toBe(1);
  });

  it('spectator 与 self-join 不落历史（观战不是上线，自己进服不是好友动态）', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    ingest(service, [
      "2026-12-11 20:38:01 I chat/server: *** 'Alice' joined the spectators",
      '2026-12-11 20:38:02 I chat/server: *** you entered the game'
    ]);

    expect(history.record).not.toHaveBeenCalled();
  });
});

describe('5 秒去重', () => {
  it('同一 (kind, name, serverKey) 在窗口内只记一次', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    // 模拟日志轮转 / 重新 attach 把同一段尾部重放两遍。
    const line = "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game";
    ingest(service, [line]);
    ingest(service, [line]);
    ingest(service, [line]);

    expect(history.record).toHaveBeenCalledTimes(1);
    // 计数仍按真实解析条数走：去重只影响落库，不影响诊断统计。
    expect(service.status().stats.joins).toBe(3);
  });

  it('不同玩家 / 不同事件类型 / 不同服务器不算重复', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    ingest(service, [
      "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game",
      "2026-12-11 20:38:02 I chat/server: *** 'Bob' entered and joined the game",
      "2026-12-11 20:38:03 I chat/server: *** 'Alice' has left the game"
    ]);
    expect(history.record).toHaveBeenCalledTimes(3);

    // 换一台服务器后的同名进服是新事件。
    ingest(service, [
      "2026-12-11 20:38:04 I client: connecting to '10.0.0.9:8303'",
      "2026-12-11 20:38:05 I chat/server: *** 'Alice' entered and joined the game"
    ]);
    expect(history.record).toHaveBeenCalledTimes(4);
    expect(history.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'online', serverAddress: '10.0.0.9:8303' })
    );
  });

  it('去重窗口过后可以再次记录', () => {
    attachWithLog();
    const history = makeHistory();
    service = buildService(history);
    service.attach();

    const line = "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game";
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000_000);
    ingest(service, [line]);
    expect(history.record).toHaveBeenCalledTimes(1);

    // 窗口内（< 5000ms）重复 → 丢弃
    nowSpy.mockReturnValue(1_004_000);
    ingest(service, [line]);
    expect(history.record).toHaveBeenCalledTimes(1);

    // 窗口外 → 正常记录
    nowSpy.mockReturnValue(1_006_000);
    ingest(service, [line]);
    expect(history.record).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });
});

describe('日志管线异常不外抛', () => {
  it('history.record 抛错只记 lastError，不打断后续行与聊天落库', () => {
    attachWithLog();
    const history = {
      record: vi.fn(() => {
        throw new Error('FOREIGN KEY constraint failed');
      })
    };
    service = buildService(history);
    service.attach();

    expect(() => {
      ingest(service!, [
        "2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game",
        '2026-12-11 20:38:02 I chat/all: Bob: hello'
      ]);
    }).not.toThrow();

    // 坏掉的只是历史写入，聊天照常落库。
    expect(chatLog.query({}).total).toBe(1);
    expect(service.status().lastError).toContain('FOREIGN KEY');
  });

  it('history 是必填依赖：即使传入的替身不完整，异常也只被隔离、不外抛', () => {
    attachWithLog();
    // history 已改为必填（防止 AppContext 漏传时静默不落库），
    // 所以「不传 history」不再是合法构造形态。这里验证的是最后一道防线：
    // 即便依赖本身是坏的（record 不存在），抛出的 TypeError 也只会被 recordError 吞掉。
    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      {} as never
    );
    service.attach();

    expect(() => {
      ingest(service!, ["2026-12-11 20:38:01 I chat/server: *** 'Alice' entered and joined the game"]);
    }).not.toThrow();
    // 计数照走：统计不该因为「历史写入失败」而失真。
    expect(service.status().stats.joins).toBe(1);
    expect(service.status().lastError).not.toBeNull();
  });
});

describe('客户端版本读取（决定规则集）', () => {
  it('ddnet-info.json 的 version 取第一个数字串', () => {
    writeFileSync(
      path.join(ddnetDir, 'ddnet-info.json'),
      JSON.stringify({ version: '20.2.1' }),
      'utf8'
    );
    expect(readClientVersion(ddnetDir)).toBe('20');
  });

  it('兼容 "0.6, 20.2.1 xxx" 这种混合格式', () => {
    writeFileSync(
      path.join(ddnetDir, 'ddnet-info.json'),
      JSON.stringify({ version: '0.6, 20.2.1 xxx' }),
      'utf8'
    );
    expect(readClientVersion(ddnetDir)).toBe('0');
  });

  it('文件不存在 / JSON 损坏 / 无 version 时返回 null（回退 v20）', () => {
    expect(readClientVersion(ddnetDir)).toBeNull();

    writeFileSync(path.join(ddnetDir, 'ddnet-info.json'), '{not json', 'utf8');
    expect(readClientVersion(ddnetDir)).toBeNull();

    writeFileSync(path.join(ddnetDir, 'ddnet-info.json'), JSON.stringify({ other: 1 }), 'utf8');
    expect(readClientVersion(ddnetDir)).toBeNull();
  });
});