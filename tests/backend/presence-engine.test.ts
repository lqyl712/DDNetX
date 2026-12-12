/**
 * PresenceEngine 单测 —— 纯函数状态机的行为锁定。
 *
 * 覆盖三块：
 *   A. 判定表（首次观测 / 同服 / 换服 / 阈值离线 / 分片 unknown / unknown 收敛 / 混合）
 *   B. 三条不变式（离线只能来自 complete、version 单调、幂等）+ 纯函数静态检查
 *   C. 与 legacy PresenceTracker 的等价性对比（切换前的安全网）
 *
 * 约定：本文件只读产品代码的公开导出，不改任何 src-electron/ 文件。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PresenceMatch, WatchPlayer } from '../../shared/contracts'
import { PresenceTracker } from '../../src-electron/services/Presence'
import {
  DEFAULT_MISS_THRESHOLD,
  EMPTY_STATE,
  findVanishedCandidates,
  reducePresence
} from '../../src-electron/domain/presence-engine'
import type {
  Observation,
  PresencePhase,
  PresenceState,
  PresenceTransition,
  SnapshotMeta
} from '../../src-electron/domain/presence-engine'

// ---------------------------------------------------------------- 测试工具

function obs(identityId: string, serverKey: string | null, name = identityId, clan = ''): Observation {
  return { identityId, name, clan, serverKey }
}

/** 全量快照（complete=true）的默认 meta。 */
function full(version: number): SnapshotMeta {
  return { version, complete: true }
}

/** 分片快照（complete=false）。 */
function shard(version: number, coveredKeys?: string[]): SnapshotMeta {
  return {
    version,
    complete: false,
    coveredKeys: coveredKeys ? new Set(coveredKeys) : undefined
  }
}

function reduce(
  prev: PresenceState,
  observations: Observation[],
  meta: SnapshotMeta,
  missThreshold = DEFAULT_MISS_THRESHOLD
) {
  return reducePresence(prev, observations, meta, missThreshold)
}

function phaseOf(state: PresenceState, identityId: string): PresencePhase | 'absent' {
  return state.items.get(identityId)?.phase ?? 'absent'
}

function itemOf(state: PresenceState, identityId: string) {
  const item = state.items.get(identityId)
  if (!item) {
    throw new Error(`缺少 identityId=${identityId}`)
  }
  return item
}

/** 压缩成可比较的「类型:身份」集合，顺序无关。 */
function typesOf(transitions: PresenceTransition[]): string[] {
  return transitions.map((transition) => `${transition.type}:${transition.identityId}`).sort()
}

function phasesOf(state: PresenceState): Record<string, PresencePhase> {
  const entries = [...state.items.values()]
    .map((item) => [item.identityId, item.phase] as const)
    .sort((left, right) => left[0].localeCompare(right[0]))
  return Object.fromEntries(entries)
}

// ---------------------------------------------------------------- A. 判定表

describe('presence-engine 判定表', () => {
  it('1. 首次观测到 serverKey → online，且首次观测不补发上线事件', () => {
    const result = reduce(EMPTY_STATE, [obs('a', 's1', 'Alice', 'T')], full(1))

    expect(result.transitions).toEqual([])
    expect(itemOf(result.state, 'a')).toMatchObject({
      identityId: 'a',
      name: 'Alice',
      clan: 'T',
      phase: 'online',
      serverKey: 's1',
      lastSeenVersion: 1,
      lastChangedVersion: 1,
      missCount: 0
    })
    expect(result.state.version).toBe(1)
  })

  it('2. 持续观测同一 server → 只刷新 lastSeenVersion，无转移', () => {
    const first = reduce(EMPTY_STATE, [obs('a', 's1')], full(1))
    const second = reduce(first.state, [obs('a', 's1')], full(2))
    const third = reduce(second.state, [obs('a', 's1')], full(3))

    expect(third.transitions).toEqual([])
    expect(itemOf(third.state, 'a')).toMatchObject({
      phase: 'online',
      serverKey: 's1',
      lastSeenVersion: 3,
      lastChangedVersion: 1
    })
  })

  it('3. 观测到但 serverKey 变了 → server-change（保持 online）', () => {
    const first = reduce(EMPTY_STATE, [obs('a', 's1')], full(1))
    const moved = reduce(first.state, [obs('a', 's2')], full(2))

    expect(moved.transitions).toHaveLength(1)
    expect(moved.transitions[0]).toMatchObject({
      identityId: 'a',
      type: 'server-change',
      serverKey: 's2',
      previousServerKey: 's1',
      fromPhase: 'online',
      toPhase: 'online'
    })
    expect(itemOf(moved.state, 'a')).toMatchObject({
      phase: 'online',
      serverKey: 's2',
      lastSeenVersion: 2,
      lastChangedVersion: 2
    })
  })

  it('4. complete=true 时连续 miss 达阈值 → offline', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state
    const missOne = reduce(online, [obs('a', null)], full(2))
    expect(missOne.transitions).toEqual([])
    expect(itemOf(missOne.state, 'a')).toMatchObject({ phase: 'online', missCount: 1, serverKey: 's1' })

    const missTwo = reduce(missOne.state, [obs('a', null)], full(3))
    expect(typesOf(missTwo.transitions)).toEqual(['offline:a'])
    expect(missTwo.transitions[0]).toMatchObject({
      fromPhase: 'online',
      toPhase: 'offline',
      // 离线时保留最后已知服务器，供下一轮覆盖范围判定使用
      serverKey: 's1',
      previousServerKey: 's1'
    })
    expect(itemOf(missTwo.state, 'a')).toMatchObject({
      phase: 'offline',
      serverKey: 's1',
      lastSeenVersion: 1,
      lastChangedVersion: 3
    })
  })

  it('5. complete=false 且上次 server 不在 coveredKeys → unknown，绝不产出 offline', () => {
    let state = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state

    for (let version = 2; version <= 6; version += 1) {
      const step = reduce(state, [obs('a', null)], shard(version, ['s9', 's10']))
      state = step.state
      // 无论缺多少轮，分片未覆盖都只能 unknown
      expect(step.transitions.map((transition) => transition.type)).not.toContain('offline')
      expect(phaseOf(state, 'a')).toBe('unknown')
      if (version === 2) {
        expect(typesOf(step.transitions)).toEqual(['unknown:a'])
        expect(step.transitions[0]).toMatchObject({ fromPhase: 'online', toPhase: 'unknown' })
      } else {
        expect(step.transitions).toEqual([])
      }
    }
  })

  /**
   * 本条用例的语义在本轮**被修正**（与 legacy 的 coveredKeys 口径对齐）。
   *
   * 旧断言：「complete=false 时即使 coveredKeys 含 s1，达阈值也只判 unknown」。
   * 那个断言把 offline 硬绑在 complete 上，丢弃了 coveredKeys 提供的**正面证据**：
   * complete=false 只表示「分页/过滤导致这一帧没取全」，不表示这些服务器没被看过。
   * 当 coveredKeys 明确含 s1 时，那台服的 clients 这一帧确实被看到了，
   * 玩家不在里面 → offline 是有证据的结论；判 unknown 属于系统性少报离线。
   *
   * 新语义：`meta.complete || observed` 都能支撑 offline，observed = 该 server 在 coveredKeys 里。
   * 缺 coveredKeys（覆盖范围未知）时行为完全不变 —— 见用例 5 与不变式 1。
   */
  it('6. complete=false 但上次 server 在 coveredKeys 内 + miss 达阈值 → 判 offline（正面证据）', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state
    const shardMeta = shard(2, ['s1', 's2'])

    const missOne = reduce(online, [obs('a', null)], shardMeta)
    expect(missOne.transitions).toEqual([])
    expect(itemOf(missOne.state, 'a')).toMatchObject({ phase: 'online', missCount: 1 })

    // 阈值 2 到达：s1 明确被观测过且玩家不在其中 → offline
    const missTwo = reduce(missOne.state, [obs('a', null)], shard(3, ['s1', 's2']))
    expect(typesOf(missTwo.transitions)).toEqual(['offline:a'])
    expect(missTwo.transitions[0]).toMatchObject({ fromPhase: 'online', toPhase: 'offline' })
    expect(phaseOf(missTwo.state, 'a')).toBe('offline')

    // 已确认离线后继续缺失：保持幂等，不再产出转移
    const missThree = reduce(missTwo.state, [obs('a', null)], shard(4, ['s1']))
    expect(missThree.transitions).toEqual([])
    expect(phaseOf(missThree.state, 'a')).toBe('offline')
  })

  it('6b. complete=false 且 coveredKeys 不含该 server → 达阈值只判 unknown', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state

    // 第一轮：s1 不在 coveredKeys 里 → 立刻落 unknown（与用例 5 同一路径），不等阈值。
    // missCount 保持 0：这一帧根本没看那台服，「缺失计数」没有意义。
    const missOne = reduce(online, [obs('a', null)], shard(2, ['s9', 's10']))
    expect(typesOf(missOne.transitions)).toEqual(['unknown:a'])
    expect(itemOf(missOne.state, 'a')).toMatchObject({ phase: 'unknown', missCount: 0 })

    // 继续缺失：仍是没看过，保持 unknown，不产出转移、计数也不动。
    const missTwo = reduce(missOne.state, [obs('a', null)], shard(3, ['s9', 's10']))
    expect(missTwo.transitions).toEqual([])
    expect(itemOf(missTwo.state, 'a')).toMatchObject({ phase: 'unknown', missCount: 0 })

    const missThree = reduce(missTwo.state, [obs('a', null)], shard(4, ['s9']))
    expect(missThree.transitions).toEqual([])
    expect(itemOf(missThree.state, 'a')).toMatchObject({ phase: 'unknown', missCount: 0 })

    // 拿到全量快照才收敛为 offline
    const converged = reduce(missThree.state, [obs('a', null)], full(5))
    expect(typesOf(converged.transitions)).toEqual(['offline:a'])
    expect(phaseOf(converged.state, 'a')).toBe('offline')
  })

  it('7. version 回退 → 状态对象不变、无转移（E5 核心）', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(3)).state
    const stale = reduce(online, [obs('b', 's2'), obs('a', null)], full(2))

    expect(stale.state).toBe(online)
    expect(stale.transitions).toEqual([])
    // 旧快照里的新玩家也不能被写进状态
    expect(phaseOf(stale.state, 'b')).toBe('absent')
  })

  it('8. version 相同重复调用 → 幂等（不重复产生转移）', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state
    const first = reduce(online, [obs('a', 's2')], full(2))
    const again = reduce(online, [obs('a', 's2')], full(2))
    const third = reduce(online, [obs('a', 's2')], full(2))

    expect(again.state).toEqual(first.state)
    expect(third.state).toEqual(first.state)
    expect(again.transitions).toEqual(first.transitions)
    expect(third.transitions).toEqual(first.transitions)
    // 第二次同版本调用被闸门挡掉：直接返回入参
    expect(reduce(first.state, [obs('a', 's3')], full(2)).state).toBe(first.state)
  })

  it('9. E2 间隔无关性：版本间距不同 / 重复调用 / 观测顺序打乱，结果一致', () => {
    // 同一观测脚本，三种「节奏」：版本密排、版本稀疏、以及每轮重复喂一次
    const script: Array<{ observations: Array<[string, string | null]>; complete: boolean }> = [
      { observations: [['a', 's1'], ['b', 's2']], complete: true },
      { observations: [['a', 's1']], complete: true },
      { observations: [], complete: true },
      { observations: [['a', 's1']], complete: true },
      { observations: [], complete: true },
      { observations: [['a', 's3']], complete: true },
      { observations: [['b', 's1']], complete: true },
      { observations: [], complete: true }
    ]

    const run = (versions: number[], { repeat, reverse }: { repeat: boolean; reverse: boolean }) => {
      let state = EMPTY_STATE
      const perRound: string[][] = []
      script.forEach((round, index) => {
        const observations = round.observations.map(([identityId, serverKey]) =>
          obs(identityId, serverKey)
        )
        if (reverse) {
          observations.reverse()
        }
        const meta: SnapshotMeta = round.complete
          ? { version: versions[index], complete: true }
          : { version: versions[index], complete: false, coveredKeys: new Set<string>() }
        const step = reduce(state, observations, meta)
        if (repeat) {
          // 同一 version 反复调用必须是零效果（E2 的「多调用/少调用」不影响语义）
          const dupFromSamePrev = reduce(state, observations, meta)
          expect(dupFromSamePrev.state).toEqual(step.state)
          expect(dupFromSamePrev.transitions).toEqual(step.transitions)
          // 已推进到该 version 后再来一次：闸门直接返回入参对象本身
          const dupFromNewState = reduce(step.state, observations, meta)
          expect(dupFromNewState.state).toBe(step.state)
          expect(dupFromNewState.transitions).toEqual([])
        }
        state = step.state
        perRound.push(typesOf(step.transitions))
      })
      return { state, perRound }
    }

    const dense = run([1, 2, 3, 4, 5, 6, 7, 8], { repeat: false, reverse: false })
    // 稀疏节奏：版本号间隔拉大，代表 refresh interval 从 5s 变成 30s
    const sparse = run([1, 10, 20, 30, 40, 50, 60, 70], { repeat: false, reverse: false })
    const repeated = run([1, 2, 3, 4, 5, 6, 7, 8], { repeat: true, reverse: true })

    // 版本号本身就是节奏（1..8 vs 1,10..70），不能直接比；比的是语义投影：
    // 三态、missCount、最后已知服务器、每轮转移类型。
    const semantics = (state: PresenceState) =>
      Object.fromEntries(
        [...state.items.values()]
          .map((item) => [
            item.identityId,
            { phase: item.phase, serverKey: item.serverKey, missCount: item.missCount }
          ])
          .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
      )

    expect(sparse.perRound).toEqual(dense.perRound)
    expect(repeated.perRound).toEqual(dense.perRound)
    expect(semantics(sparse.state)).toEqual(semantics(dense.state))
    expect(semantics(repeated.state)).toEqual(semantics(dense.state))
    // 只有 version 这一项随节奏变化，其余完全一致
    expect(dense.state.version).toBe(8)
    expect(sparse.state.version).toBe(70)
    expect(phasesOf(dense.state)).toEqual({ a: 'offline', b: 'online' })
  })

  it('10. unknown 收敛：unknown 后拿到 complete=true 且确实不在 → offline', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state
    const unknown = reduce(online, [obs('a', null)], shard(2, ['s9'])).state
    expect(phaseOf(unknown, 'a')).toBe('unknown')

    const converged = reduce(unknown, [obs('a', null)], full(3))
    expect(typesOf(converged.transitions)).toEqual(['offline:a'])
    expect(converged.transitions[0]).toMatchObject({
      fromPhase: 'unknown',
      toPhase: 'offline',
      serverKey: 's1'
    })
    expect(phaseOf(converged.state, 'a')).toBe('offline')
  })

  it('11. 空 observations + 空 prev → 空结果，只推进 version', () => {
    const result = reduce(EMPTY_STATE, [], full(1))

    expect(result.transitions).toEqual([])
    expect(result.state.items.size).toBe(0)
    expect(result.state.version).toBe(1)
    expect(reduce(EMPTY_STATE, [], full(1)).state).toEqual(result.state)
  })

  it('12. 多玩家混合场景：三个身份各自按表收敛', () => {
    let state = reduce(
      EMPTY_STATE,
      [obs('a', 's1'), obs('b', 's1'), obs('c', 's2')],
      full(1)
    ).state

    // v2：a 换服、b 缺失、c 缺失
    let step = reduce(state, [obs('a', 's3'), obs('b', null), obs('c', null)], full(2))
    expect(typesOf(step.transitions)).toEqual(['server-change:a'])
    state = step.state

    // v3：b、c 第二轮缺失 → 双双 offline；a 仍在 s3
    step = reduce(state, [obs('a', 's3'), obs('b', null), obs('c', null)], full(3))
    expect(typesOf(step.transitions)).toEqual(['offline:b', 'offline:c'])
    state = step.state

    // v4：b 上线（不同服务器），c 依旧离线
    step = reduce(state, [obs('a', 's3'), obs('b', 's4'), obs('c', null)], full(4))
    expect(typesOf(step.transitions)).toEqual(['online:b'])
    expect(step.transitions[0]).toMatchObject({
      identityId: 'b',
      fromPhase: 'offline',
      toPhase: 'online',
      serverKey: 's4',
      previousServerKey: 's1'
    })
    expect(phasesOf(step.state)).toEqual({ a: 'online', b: 'online', c: 'offline' })
  })
})

// ---------------------------------------------------------------- B. 不变式

describe('presence-engine 不变式', () => {
  /**
   * ⚠️ 不变式 1 在本轮被**重新表述**（不是放宽）。
   *
   * 旧表述：「complete=false 的任何组合都不产出 offline」。
   * 那条表述把 offline 硬绑在 complete 上，与 legacy 的判定表冲突（见用例 6）。
   *
   * 新表述（与 legacy 逐行一致）：
   *   offline 当且仅当「该 server 被明确观测到（在 coveredKeys 里）或分页完整」，
   *   且不得被覆盖集合明确排除。
   * 因此 `complete=false` 本身不再是免死金牌，但「没看过这台服」仍然是：
   * 下面按覆盖形态分别断言，而不是笼统地禁止 offline。
   */
  it('不变式 1：offline 只可能来自「分页完整」或「该 server 被明确覆盖」', () => {
    const thresholds = [1, 2, 3, 5]

    /** 覆盖形态 → 是否允许产出 offline（该 server 被看过，或有全量视图）。 */
    const coverageShapes: Array<{ meta: SnapshotMeta; allowsOffline: boolean }> = [
      // 覆盖范围未知：一律不允许（与旧行为一致，最保守）。
      { meta: shard(2), allowsOffline: false },
      { meta: shard(2, []), allowsOffline: false },
      // 明确不含 s1：这一帧根本没看它，没有任何证据。
      { meta: shard(2, ['other']), allowsOffline: false },
      // 明确含 s1：看过且不在 → 允许。
      { meta: shard(2, ['s1']), allowsOffline: true },
      { meta: shard(2, ['s1', 's2']), allowsOffline: true }
    ]

    for (const threshold of thresholds) {
      for (const { meta, allowsOffline } of coverageShapes) {
        let state = reduce(EMPTY_STATE, [obs('a', 's1')], full(1)).state
        let sawOffline = false
        for (let round = 0; round < 8; round += 1) {
          const step = reduce(state, [obs('a', null)], { ...meta, version: 2 + round }, threshold)
          const hasOffline = step.transitions.some((transition) => transition.type === 'offline')
          if (!allowsOffline) {
            // 没看过这台服 → 无论多少轮、阈值多低，都绝不能产出 offline。
            expect(hasOffline).toBe(false)
            expect(phaseOf(step.state, 'a')).not.toBe('offline')
          }
          sawOffline = sawOffline || hasOffline
          state = step.state
        }
        if (allowsOffline) {
          // 看过且连续缺失达阈值 → 必须真的收敛出 offline（否则就是少报）。
          expect(sawOffline).toBe(true)
          expect(phaseOf(state, 'a')).toBe('offline')
        }
      }
    }
  })

  it('不变式 2：version 严格单调，任意回退序列都不会改写状态', () => {
    // 不变式是「旧状态不被改写」，因此 state 必须是 const：
    // 任何对它的重新赋值都会让这条断言失去意义。
    const state = reduce(EMPTY_STATE, [obs('a', 's1')], full(5)).state
    const versions = [4, 5, 3, 1, 5, 2, 0, -1]

    for (const version of versions) {
      const step = reduce(state, [obs('a', 's9'), obs('b', 's9')], full(version))
      expect(step.state).toBe(state)
      expect(step.transitions).toEqual([])
    }

    expect(state.version).toBe(5)
    expect(phasesOf(state)).toEqual({ a: 'online' })
  })

  it('不变式 3：同一 (prev, observations, meta) 重复调用结果完全相同', () => {
    const online = reduce(EMPTY_STATE, [obs('a', 's1'), obs('b', 's2')], full(1)).state
    const calls = [
      reduce(online, [obs('a', null), obs('b', null)], full(2)),
      reduce(online, [obs('a', null), obs('b', null)], full(2)),
      reduce(online, [obs('b', null), obs('a', null)], full(2))
    ]

    expect(calls[1].state).toEqual(calls[0].state)
    expect(calls[1].transitions).toEqual(calls[0].transitions)
    expect(calls[2].state).toEqual(calls[0].state)
    expect(calls[2].transitions).toEqual(calls[0].transitions)
    // 输入不被就地修改
    expect(phasesOf(online)).toEqual({ a: 'online', b: 'online' })
  })

  it('纯函数静态检查：无 IO / 无时间 / 无随机 import 与调用', () => {
    // jsdom 环境里的 URL 不是 file: scheme，直接按项目根的相对路径读
    const source = readFileSync(resolve(process.cwd(), 'src-electron/domain/presence-engine.ts'), 'utf8')

    const imports = source.match(/^import .*$/gm) ?? []
    expect(imports).toEqual([])

    // 注释里会提到被禁止的模块名，静态检查只扫代码本身
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')

    expect(code).not.toMatch(/\bDate\b/)
    expect(code).not.toMatch(/\bperformance\b/)
    expect(code).not.toMatch(/\bsetTimeout\b|\bsetInterval\b/)
    expect(code).not.toMatch(/Math\.random/)
    expect(code).not.toMatch(/node:fs|node:sqlite|require\(|electron/)
  })
})

// ---------------------------------------------------------------- 改名线索

describe('presence-engine 改名线索 findVanishedCandidates', () => {
  it('同服 A 消失 + 新名字 B 出现 → 配对成功', () => {
    const prev = reduce(EMPTY_STATE, [obs('a', 's1', 'Alice', 'T')], full(1)).state
    const candidates = findVanishedCandidates(
      prev,
      [obs('b', 's1', 'Bob', 'T'), obs('a', null)],
      full(2)
    )

    expect(candidates).toEqual([
      { vanishedIdentityId: 'a', vanishedName: 'Alice', serverKey: 's1', version: 2 }
    ])
  })

  it('A 消失但新名字出现在别的服 → 不配对', () => {
    const prev = reduce(EMPTY_STATE, [obs('a', 's1', 'Alice', 'T')], full(1)).state
    const candidates = findVanishedCandidates(prev, [obs('b', 's2', 'Bob', 'T')], full(2))

    expect(candidates).toEqual([])
  })

  it('无人消失 → 返回空数组（B 只是新加入，不是改名）', () => {
    const prev = reduce(EMPTY_STATE, [obs('a', 's1', 'Alice', 'T')], full(1)).state
    const candidates = findVanishedCandidates(
      prev,
      [obs('a', 's1', 'Alice', 'T'), obs('b', 's1', 'Bob', 'T')],
      full(2)
    )

    expect(candidates).toEqual([])
  })

  it('同服一对多 / 多对一时视为歧义，不产出候选', () => {
    const prev = reduce(
      EMPTY_STATE,
      [obs('a1', 's1', 'Alice'), obs('a2', 's1', 'Amy'), obs('x', 's3')],
      full(1)
    ).state

    const twoVanished = findVanishedCandidates(
      prev,
      [obs('b', 's1', 'Bob'), obs('a1', null), obs('a2', null), obs('x', 's3')],
      full(2)
    )
    expect(twoVanished).toEqual([])

    const twoArrived = findVanishedCandidates(
      prev,
      [obs('b1', 's3', 'Bob'), obs('b2', 's3', 'Carl'), obs('a1', null), obs('a2', null)],
      full(2)
    )
    expect(twoArrived).toEqual([])
  })

  it('过期 version 不参与推断（与 reducePresence 同一闸门）', () => {
    const prev = reduce(EMPTY_STATE, [obs('a', 's1', 'Alice', 'T')], full(3)).state
    expect(findVanishedCandidates(prev, [obs('b', 's1', 'Bob')], full(2))).toEqual([])
    expect(findVanishedCandidates(prev, [obs('b', 's1', 'Bob')], full(3))).toEqual([])
  })
})

// ---------------------------------------------------------------- C. legacy 等价性

const SKIN = { name: 'default', colorBody: 0, colorFeet: 0 }

function makeMatch(name: string, clan: string, serverAddress: string): PresenceMatch {
  return {
    name,
    clan,
    serverAddress,
    serverName: serverAddress,
    serverLocation: '',
    map: 'Kinta',
    gameType: 'DDNet',
    score: 0,
    team: 0,
    afk: false,
    skin: SKIN
  }
}

function makeWatchPlayer(id: number, name: string, clan = ''): WatchPlayer {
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

/** 单轮驱动：同一批玩家同时喂给 legacy tracker 与纯引擎。 */
interface RoundSpec {
  /** playerId → 所在的 serverAddress；null 表示本轮未观测到。 */
  placement: Array<{ playerId: number; name: string; clan?: string; server: string | null }>
  complete: boolean
  coveredKeys?: string[]
}

interface EquivalenceResult {
  legacyPerRound: string[][]
  purePerRound: string[][]
  legacyPhases: Record<number, string>
  purePhases: Record<string, string>
}

function runEquivalence(rounds: RoundSpec[]): EquivalenceResult {
  const tracker = new PresenceTracker()
  const now = new Date('2026-01-01T00:00:00.000Z')
  const watched = rounds
    .flatMap((round) => round.placement)
    .filter(
      (entry, index, all) => all.findIndex((other) => other.playerId === entry.playerId) === index
    )
    .map((entry) => makeWatchPlayer(entry.playerId, entry.name, entry.clan ?? ''))

  let pureState = EMPTY_STATE
  const legacyPerRound: string[][] = []
  const purePerRound: string[][] = []

  rounds.forEach((round, index) => {
    const version = index + 1
    const legacyObservations = round.placement.map((entry) => ({
      playerId: entry.playerId,
      name: entry.name,
      clan: entry.clan ?? '',
      matches: entry.server === null ? [] : [makeMatch(entry.name, entry.clan ?? '', entry.server)]
    }))
    const legacyTransitions = tracker.apply(
      legacyObservations,
      now,
      2,
      round.complete
        ? { complete: true }
        : { complete: false, servers: round.coveredKeys ? new Set(round.coveredKeys) : undefined }
    )
    legacyPerRound.push(
      legacyTransitions
        .map((transition) => `${transition.type}:${transition.playerId}`)
        .sort()
    )

    const pureObservations: Observation[] = round.placement.map((entry) => ({
      identityId: `p${entry.playerId}`,
      name: entry.name,
      clan: entry.clan ?? '',
      serverKey: entry.server
    }))
    const pureStep = reducePresence(
      pureState,
      pureObservations,
      {
        version,
        complete: round.complete,
        coveredKeys: round.coveredKeys ? new Set(round.coveredKeys) : undefined
      },
      2
    )
    pureState = pureStep.state
    purePerRound.push(
      pureStep.transitions.map((transition) => `${transition.type}:${transition.identityId}`).sort()
    )
  })

  const legacySnapshot = tracker.snapshot(watched, 'official', now)
  const legacyPhases: Record<number, string> = {}
  for (const entry of legacySnapshot.watched) {
    legacyPhases[entry.playerId] = entry.state
  }

  const purePhases: Record<string, string> = {}
  for (const item of pureState.items.values()) {
    purePhases[item.identityId] = item.phase
  }

  return { legacyPerRound, purePerRound, legacyPhases, purePhases }
}

describe('presence-engine 与 legacy PresenceTracker 等价性', () => {
  it('全量快照序列：逐轮转移类型与玩家集合完全一致，最终三态一致', () => {
    const result = runEquivalence([
      { placement: [{ playerId: 1, name: 'Alice', server: 's1' }, { playerId: 2, name: 'Bob', server: 's2' }], complete: true },
      { placement: [{ playerId: 1, name: 'Alice', server: 's1' }], complete: true },
      { placement: [{ playerId: 1, name: 'Alice', server: 's1' }], complete: true },
      { placement: [{ playerId: 1, name: 'Alice', server: 's1' }, { playerId: 2, name: 'Bob', server: 's2' }], complete: true },
      { placement: [{ playerId: 2, name: 'Bob', server: 's2' }], complete: true },
      { placement: [], complete: true },
      { placement: [{ playerId: 1, name: 'Alice', server: 's3' }, { playerId: 2, name: 'Bob', server: 's1' }], complete: true },
      { placement: [{ playerId: 1, name: 'Alice', server: 's3' }], complete: true },
      { placement: [], complete: true },
      { placement: [], complete: true }
    ])

    // 纯引擎用 p<id> 作为 identityId，legacy 用数字 playerId；只比语义不比字段名
    const normalize = (round: string[]): string[] =>
      round.map((entry) => entry.replace(/:p(\d+)$/, ':$1'))

    expect(result.purePerRound.map(normalize)).toEqual(result.legacyPerRound)
    expect(result.purePhases).toEqual({
      p1: result.legacyPhases[1],
      p2: result.legacyPhases[2]
    })
    // 末尾两轮全空：Alice 也被判离线，两边必须同步
    expect(result.legacyPhases).toEqual({ 1: 'offline', 2: 'offline' })
    expect(result.purePhases).toEqual({ p1: 'offline', p2: 'offline' })
  })

  it('分片快照序列：最终三态一致（首轮 unknown 的时点差异已单独记录）', () => {
    const result = runEquivalence([
      { placement: [{ playerId: 1, name: 'Alice', server: 's1' }], complete: true },
      { placement: [], complete: false, coveredKeys: ['s9'] },
      { placement: [], complete: false, coveredKeys: ['s9'] },
      { placement: [], complete: true }
    ])

    // 最终态必须一致：都收敛到 offline
    expect(result.legacyPhases[1]).toBe('offline')
    expect(result.purePhases.p1).toBe('offline')

    // 已知语义差异（有意为之）：纯引擎按设计表第 1 行「未覆盖即 unknown」，
    // 第一轮未覆盖分片就产出 unknown；legacy 先攒 missCount 到阈值才判 unknown。
    expect(result.purePerRound[1]).toEqual(['unknown:p1'])
    expect(result.legacyPerRound[1]).toEqual([])
    // 第二轮 legacy 补上 unknown；纯引擎此时已稳定在 unknown（无转移）
    expect(result.legacyPerRound[2]).toEqual(['unknown:1'])
    expect(result.purePerRound[2]).toEqual([])
    // 收敛轮两者一致（纯引擎 identityId 是 p1，legacy 是数字 1，只比语义）
    expect(result.purePerRound[3].map((entry) => entry.replace(/:p(\d+)$/, ':$1'))).toEqual(
      result.legacyPerRound[3]
    )
  })
})
