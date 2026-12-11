/**
 * M0 基线记录（E3/E4/E5）——这不是回归测试。
 *
 * 本文件的三个 describe 描述 DDNetX M0 阶段的「已知缺陷」，每个用例都用
 * `it.fails` 包住：断言失败才是预期结果，失败即证据。
 *
 *   E3  改名连续性   —— 无 identity 概念，改名被记成「离线 + 未知新人」
 *   E4  解析脆弱性   —— toNumber(undefined) / toNumber('abc') 都回退 0，静默成功
 *   E5  快照版本单调 —— PresenceSnapshot 没有 version 字段，旧快照可覆盖新快照
 *
 * 所以本文件「通过」= 缺陷仍在。M1 修复后 vitest 会报
 * 「expected test to fail, but it passed」，那是修复完成的信号：
 * 届时把 `it.fails` 改回 `it`，不要删除用例。
 *
 * 约定：本文件只读 src-electron/ 与 shared/ 的公开导出，不改任何产品代码。
 */
import { describe, expect, it } from 'vitest'
import type { PresenceMatch, PresenceSnapshot, ServerClient, WatchPlayer } from '../../shared/contracts'
import { mapPlayerDetail } from '../../src-electron/services/DdnetApi'
import { PresenceTracker } from '../../src-electron/services/Presence'

const SKIN = { name: 'default', colorBody: 0, colorFeet: 0 }

function makeWatchPlayer(id: number, name: string, clan: string): WatchPlayer {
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
    createdAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z'
  }
}

function makeClient(name: string, clan: string): ServerClient {
  return { name, clan, country: -1, score: 0, isPlayer: true, afk: false, team: 0, skin: SKIN }
}

function makeMatch(name: string, clan: string, serverAddress: string): PresenceMatch {
  return {
    name,
    clan,
    serverAddress,
    serverName: `Server ${serverAddress}`,
    serverLocation: 'CN',
    map: 'Kinta',
    gameType: 'DDNet',
    score: 0,
    team: 0,
    afk: false,
    skin: SKIN
  }
}

const WATCHED_ALICE = makeWatchPlayer(1, 'Alice', 'T')
const T0 = '2026-01-01T00:00:00.000Z'
const T1 = '2026-01-01T00:00:30.000Z'

describe('E3 改名连续性（已知缺陷：无 identity 概念）', () => {
  it.fails('Alice 在 S1 改名 Bob 后，应记 1 身份 / 2 别名 / 会话不中断 / 无离线+上线通知对', () => {
    // ---- 造数据：同一个 server S1 的连续两帧快照 ----
    // 第 1 帧：clients = [{ name: 'Alice', clan: 'T' }]
    // 第 2 帧：clients = [{ name: 'Bob',   clan: 'T' }]，Alice 消失
    // （这里的 makeClient 保持同一份形态，仅用于说明两帧 clients 的差异）
    const frame1Clients = [makeClient('Alice', 'T')]
    const frame2Clients = [makeClient('Bob', 'T')]
    expect(frame1Clients[0].clan).toBe(frame2Clients[0].clan) // 只有名字变了

    const tracker = new PresenceTracker()
    const t0 = new Date(T0)
    const t1 = new Date(T1)

    // 第 1 帧：watchlist 玩家 Alice(clan T) 命中 S1
    const frame1 = tracker.apply(
      [
        {
          playerId: WATCHED_ALICE.id,
          name: WATCHED_ALICE.name,
          clan: WATCHED_ALICE.clan,
          matches: frame1Clients.map((client) => makeMatch(client.name, client.clan, 'S1'))
        }
      ],
      t0,
      1
    )
    expect(frame1).toEqual([]) // 首帧只建立状态，不产生通知

    // 第 2 帧：Alice 消失、Bob 出现。tracker 只按 watched name('Alice') 精确匹配，
    // 因此观察到的是「Alice 缺失」，而不是「Alice 改名为 Bob」。
    const frame2 = tracker.apply(
      [
        {
          playerId: WATCHED_ALICE.id,
          name: WATCHED_ALICE.name,
          clan: WATCHED_ALICE.clan,
          matches: []
        }
      ],
      t1,
      1
    )

    const snapshot = tracker.snapshot([WATCHED_ALICE], 'official', t1)
    const entry = snapshot.watched[0] as unknown as { aliases?: string[]; identityId?: number }

    // ---- 断言 1：只有 1 个身份 ----
    // 现象：数量的确还是 1（watchlist 只有一条），但模型里根本没有 identity 概念，
    // 也没有 identityId 字段；改名会分裂成「离线的 Alice」+「未知的 Bob」两段认知。
    expect(entry.identityId).toBe(WATCHED_ALICE.id)

    // ---- 断言 2：2 个别名（Alice 与 Bob 同属一个身份）----
    // 必然失败：WatchedPresence 只有单个 name 字段，没有 aliases。
    // 实测 entry.aliases === undefined。
    expect(entry.aliases).toEqual(['Alice', 'Bob'])

    // ---- 断言 3：会话不中断 ----
    // 必然失败：当前 detectRename 只用于 PresenceService（未在本文件触达），
    // 而 PresenceTracker.apply 在 matches 为空且 misses 达到阈值时立刻判离线。
    // 实测 frame2 === [{ type: 'offline' }]。
    expect(frame2.filter((transition) => transition.type === 'offline')).toEqual([])
    expect(snapshot.watched[0].state).toBe('online')

    // ---- 断言 4：不存在 offline + online 通知对 ----
    // 改名在 M1 应记成一次 rename 事件，不应演绎成「离线又上线」。
    // 当前实现里离线一侧已成立（真实实现必然会落进 offline+online 的成对通知路径）。
    const offlineTransitions = frame2.filter((transition) => transition.type === 'offline')
    const onlineTransitions = frame2.filter((transition) => transition.type === 'online')
    expect(offlineTransitions.length + onlineTransitions.length).toBe(0)
  })
})

describe('E4 网页响应缺字段 / 类型错（已知缺陷：静默变 0）', () => {
  it.fails('玩家详情缺 points 字段时应报 SCHEMA_MISMATCH，而不是返回 points=0', () => {
    // 真实 players.json 的玩家对象一定带 points: { points, rank }；这里整体删除。
    const broken = {
      player: 'Alice',
      team_rank: { points: 4, rank: 8 },
      rank: { points: 9, rank: 12 }
    }

    // 为什么当前必然失败：
    // mapPlayerDetail -> mapRankValue(record.points)
    //   isRecord(undefined) === false -> 取 {}
    //   toNumber(undefined, 0) -> Number(undefined) = NaN -> Number.isFinite 为 false -> 回退 0
    // 实测：不抛错，返回 { rank: null, points: 0 }。
    const run = (): unknown => mapPlayerDetail(broken, 'Alice', 'official', T0)

    expect(run).toThrow()
    expect(errorCodeOf(run)).toBe('SCHEMA_MISMATCH')
  })

  it.fails('玩家详情 points.points 为字符串 "abc" 时应报 SCHEMA_MISMATCH，而不是返回 0', () => {
    // 网页改版时字段类型漂移（对象变字符串、数组变对象）是常态，应当被 schema 拦下。
    const broken = {
      player: 'Alice',
      points: { points: 'abc', rank: 1 },
      team_rank: { points: 4, rank: 8 }
    }

    // 为什么当前必然失败：
    // mapRankValue(record.points) -> toNumber('abc', 0) -> Number('abc') = NaN -> 回退 0
    // 实测：不抛错，返回 { rank: 1, points: 0 }。
    const run = (): unknown => mapPlayerDetail(broken, 'Alice', 'official', T0)

    expect(run).toThrow()
    expect(errorCodeOf(run)).toBe('SCHEMA_MISMATCH')
  })
})

describe('E5 快照版本单调（已知缺陷：PresenceSnapshot 无 version 字段）', () => {
  it.fails('PresenceSnapshot 应带 version，且旧版本快照不得覆盖新版本', () => {
    // ---- 第 1 段：契约层 ----
    // shared/contracts.ts 的 PresenceSnapshot 当前字段为
    // { watched, self, selfServer, updatedAt, source }，没有 version。
    // 实测：Object.keys(snapshot) 与 typeof snapshot.version === 'undefined'。
    const hasVersion = (snapshot: PresenceSnapshot | null): boolean =>
      snapshot !== null && typeof (snapshot as unknown as { version?: unknown }).version === 'number'

    const tracker = new PresenceTracker()
    tracker.apply([{ playerId: WATCHED_ALICE.id, name: 'Alice', clan: 'T', matches: [] }], new Date(T0), 1)

    const newerSnapshot = tracker.snapshot([WATCHED_ALICE], 'official', new Date(T1))
    const olderSnapshot = tracker.snapshot([WATCHED_ALICE], 'official', new Date(T0))

    expect(hasVersion(newerSnapshot)).toBe(true)

    // ---- 第 2 段：运行时 ----
    // 朴素复刻 PresenceService 的 last-writer-wins：currentSnapshot 直接赋值，
    // 没有任何版本闸门（见 Presence.ts:376 this.currentSnapshot = {...}）。
    let current: PresenceSnapshot | null = null
    const applySnapshot = (incoming: PresenceSnapshot): void => {
      current = incoming
    }

    applySnapshot(newerSnapshot) // v1 到达
    applySnapshot(olderSnapshot) // v0 乱序到达

    // 有版本闸门时，v0 应被丢弃，current 仍应是 updatedAt = T1 的新快照；
    // 当前实现没有任何保护，后到的 v0 直接覆盖，updatedAt 变成 T0。
    expect((current as unknown as PresenceSnapshot).updatedAt).toBe(T1)
  })
})

/** 取出同步抛错对象的 code；不抛错时返回 null。 */
function errorCodeOf(run: () => unknown): unknown {
  try {
    run()
    return null
  } catch (error) {
    return (error as { code?: unknown }).code ?? null
  }
}
