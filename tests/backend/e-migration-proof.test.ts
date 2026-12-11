/**
 * E3/E5 迁移证明：纯 PresenceEngine 已能表达 M0 记录的两个缺陷场景。
 *
 * M0 的 tests/backend/e-series.test.ts 用 it.fails 记录缺陷（通过 = 缺陷仍在）。
 * 本文件用新的纯引擎重写同样的场景，断言**正确行为**——它现在是绿的，
 * 说明阶段 D 的引擎已经具备修复能力。剩余工作是把 PresenceService 接上去。
 *
 * 对应文档：docs/architecture/PRESENCE-ENGINE-DESIGN.md 第四节
 */
import { describe, expect, it } from 'vitest'
import {
  EMPTY_STATE,
  findVanishedCandidates,
  reducePresence,
  type Observation,
  type PresenceState,
  type SnapshotMeta
} from '../../src-electron/domain/presence-engine'

function obs(identityId: string, serverKey: string | null, name: string, clan = 'T'): Observation {
  return { identityId, name, clan, serverKey }
}

function full(version: number): SnapshotMeta {
  return { version, complete: true }
}

function partial(version: number, coveredKeys: string[]): SnapshotMeta {
  return { version, complete: false, coveredKeys: new Set(coveredKeys) }
}

describe('E5 快照版本单调（阶段 D 已修复）', () => {
  it('旧版本快照不得覆盖新版本状态', () => {
    const first = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(5))
    expect(first.state.version).toBe(5)

    // 注入一个 version 更小的旧快照（模拟网络乱序 / 并发请求后到）
    const stale = reducePresence(first.state, [], full(3))
    expect(stale.transitions).toEqual([])
    expect(stale.state).toBe(first.state)
    expect(stale.state.items.get('p1')?.phase).toBe('online')
  })

  it('相同版本重复调用是幂等的', () => {
    const first = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(7))
    const again = reducePresence(first.state, [obs('p1', 's1:8303', 'Alice')], full(7))
    expect(again.transitions).toEqual([])
    expect([...again.state.items.keys()]).toEqual([...first.state.items.keys()])
  })
})

describe('E3 改名连续性（阶段 D 引擎 + 阶段 C resolver 已具备）', () => {
  it('identityId 稳定则改名不产生 offline/online 抖动', () => {
    // 关键：改名时 identityId 不变（由 IdentityResolver 保证），只有 name 变
    const before = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(1))
    expect(before.state.items.get('p1')?.phase).toBe('online')

    const after = reducePresence(before.state, [obs('p1', 's1:8303', 'Bob')], full(2))

    // 没有任何离上线通知对
    expect(after.transitions.filter((t) => t.type === 'offline')).toEqual([])
    expect(after.transitions.filter((t) => t.type === 'online')).toEqual([])
    expect(after.state.items.get('p1')?.phase).toBe('online')
    expect(after.state.items.get('p1')?.name).toBe('Bob')
  })

  it('改名 + 同服换人可被 findVanishedCandidates 识别为改名线索', () => {
    const prev = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(1)).state

    // Alice 消失，Bob 在同一台服务器出现
    const candidates = findVanishedCandidates(prev, [obs('p2', 's1:8303', 'Bob')], full(2))
    expect(candidates).toHaveLength(1)
    expect(candidates[0].vanishedName).toBe('Alice')
    expect(candidates[0].serverKey).toBe('s1:8303')
    expect(candidates[0].version).toBe(2)
  })

  it('改名 + 换服时不会误配', () => {
    const prev = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(1)).state
    const candidates = findVanishedCandidates(prev, [obs('p2', 's2:8303', 'Bob')], full(2))
    expect(candidates).toEqual([])
  })
})

describe('H10 未知 vs 离线（M0 发现的结构性缺陷）', () => {
  it('分片快照未覆盖该服务器时不产出 offline', () => {
    const prev = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(1)).state

    // 只覆盖了 s9，没覆盖 s1 —— 玩家可能就在 s1，我们看不见
    const next = reducePresence(prev, [], partial(2, ['s9:8303']))
    expect(next.transitions.filter((t) => t.type === 'offline')).toEqual([])
    expect(next.state.items.get('p1')?.phase).toBe('unknown')
  })

  it('全量快照确认不在才算离线', () => {
    let state: PresenceState = reducePresence(EMPTY_STATE, [obs('p1', 's1:8303', 'Alice')], full(1)).state
    // 连续两次全量快照都没看到 → 达到 missThreshold 判离线
    state = reducePresence(state, [], full(2)).state
    state = reducePresence(state, [], full(3)).state
    expect(state.items.get('p1')?.phase).toBe('offline')
  })
})
