/**
 * legacy 在线状态机（PresenceTracker）。
 *
 * 从 Presence.ts 抽出，行为逐字保持不变——它是 pure 引擎的「回滚底本」：
 * 无论 presenceEngine 开关怎么切，这个 tracker 的内部状态都必须保持连续，
 * 随时切回 legacy 都不能丢状态（见 presence-wiring.test.ts 的三模式切换用例）。
 *
 * 唯一的行为修正：`resolveMissing` 的覆盖范围比较改为**规范化后**比较
 * （toServerKey 口径），因为 coverage.servers 来自 ServerQueryResult.coveredKeys
 * （host:port 小写键），而 previousMatch.serverAddress 来自 servers.json 的原始地址。
 * 两者绝大多数时候逐字相同，但大小写/端口前导零不同就会漏判覆盖 → 误判离线。
 */
import type { PresenceMatch, PresenceSnapshot, PresenceState, WatchedPresence, WatchPlayer } from '@shared/contracts'
import { toServerKey } from '../collector/snapshot-source'
import {
  DEFAULT_MISS_THRESHOLD,
  FULL_SNAPSHOT,
  missThresholdFor,
  type PresenceObservation,
  type PresenceTransition,
  type SnapshotCoverage
} from './presence-core'

export { missThresholdFor }

interface TrackerState {
  initialized: boolean
  state: PresenceState
  name: string
  misses: number
  matches: PresenceMatch[]
  lastSeenAt: string | null
  lastChangedAt: string | null
}

export class PresenceTracker {
  private readonly states = new Map<number, TrackerState>()

  apply(
    observations: PresenceObservation[],
    now = new Date(),
    missThreshold = DEFAULT_MISS_THRESHOLD,
    coverage: SnapshotCoverage = FULL_SNAPSHOT
  ): PresenceTransition[] {
    const transitions: PresenceTransition[] = []
    const seen = new Set<number>()
    const threshold = Math.max(1, Math.trunc(missThreshold))

    for (const observation of observations) {
      seen.add(observation.playerId)
      const current =
        this.states.get(observation.playerId) ??
        ({
          initialized: false,
          state: 'unknown',
          name: '',
          misses: 0,
          matches: [],
          lastSeenAt: null,
          lastChangedAt: null
        } satisfies TrackerState)
      current.name = observation.name
      const previousMatch = current.matches[0] ?? null
      const nextMatch = observation.matches[0] ?? null

      if (nextMatch) {
        current.misses = 0
        current.lastSeenAt = now.toISOString()

        if (!current.initialized) {
          current.state = 'online'
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          current.initialized = true
        } else if (current.state !== 'online') {
          current.state = 'online'
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          transitions.push({
            playerId: observation.playerId,
            name: observation.name,
            type: 'online',
            match: nextMatch,
            previous: previousMatch,
            notify: true,
            changedAt: current.lastChangedAt
          })
        } else if (serverAddressSetChanged(previousMatch, nextMatch)) {
          current.matches = observation.matches
          current.lastChangedAt = now.toISOString()
          transitions.push({
            playerId: observation.playerId,
            name: observation.name,
            type: 'server-change',
            match: nextMatch,
            previous: previousMatch,
            notify: true,
            changedAt: current.lastChangedAt
          })
        } else {
          current.matches = observation.matches
        }
      } else {
        if (!current.initialized) {
          current.initialized = true
          current.misses = 0
          current.state = 'unknown'
        } else if (current.state === 'online') {
          current.misses += 1
          if (current.misses >= threshold) {
            const presence = this.resolveMissing(previousMatch, coverage)
            current.state = presence.state
            current.lastChangedAt = now.toISOString()
            transitions.push({
              playerId: observation.playerId,
              name: observation.name,
              type: presence.transition,
              match: previousMatch,
              previous: previousMatch,
              // 只有真正判定离线才发通知；unknown 是「看不全」而非事实变化。
              notify: presence.transition === 'offline',
              changedAt: current.lastChangedAt
            })
            current.matches = []
          }
        } else if (current.state === 'unknown' && current.lastSeenAt) {
          this.convergeUnknownToOffline(current, coverage, now, transitions, {
            playerId: observation.playerId,
            name: observation.name
          })
        }
      }

      this.states.set(observation.playerId, current)
    }

    for (const [playerId, state] of this.states) {
      if (seen.has(playerId)) {
        continue
      }
      if (state.state === 'online') {
        state.misses += 1
        if (state.misses >= threshold) {
          const previousMatch = state.matches[0] ?? null
          const presence = this.resolveMissing(previousMatch, coverage)
          state.state = presence.state
          state.lastChangedAt = now.toISOString()
          if (state.name) {
            transitions.push({
              playerId,
              name: state.name,
              type: presence.transition,
              match: previousMatch,
              previous: previousMatch,
              notify: presence.transition === 'offline',
              changedAt: state.lastChangedAt
            })
          }
          state.matches = []
        }
      } else if (state.state === 'unknown' && state.lastSeenAt) {
        this.convergeUnknownToOffline(state, coverage, now, transitions, {
          playerId,
          name: state.name
        })
      }
    }

    return transitions
  }

  /**
   * 投影快照。
   *
   * `complete` 必须由调用方从数据源（ServerQueryResult.complete）透传：
   * 前端要靠它区分「这一帧确实没人」与「这一帧没看全」。
   */
  snapshot(
    watched: WatchPlayer[],
    source: PresenceSnapshot['source'],
    now = new Date(),
    complete = true
  ): PresenceSnapshot {
    const entries: WatchedPresence[] = watched.map((player) => {
      const state = this.states.get(player.id)
      return {
        playerId: player.id,
        name: player.name,
        clan: player.clan,
        state: state?.state ?? 'unknown',
        matches: state?.matches ?? [],
        lastSeenAt: state?.lastSeenAt ?? null,
        lastChangedAt: state?.lastChangedAt ?? null
      }
    })

    return {
      watched: entries,
      self: null,
      selfServer: null,
      updatedAt: now.toISOString(),
      source,
      complete
    }
  }

  /**
   * unknown → offline 收敛：只有拿到全量快照时才能把「未知」升级为「确认离线」，
   * 否则玩家会永远卡在 unknown（分片模式下可能一直看不到那台服务器）。
   * 这条路径不再发通知（unknown 阶段已经压过一次），只补历史与会话收尾。
   */
  private convergeUnknownToOffline(
    state: TrackerState,
    coverage: SnapshotCoverage,
    now: Date,
    transitions: PresenceTransition[],
    identity: { playerId: number; name: string }
  ): void {
    if (!coverage.complete) {
      return
    }
    state.state = 'offline'
    state.lastChangedAt = now.toISOString()
    if (state.name) {
      transitions.push({
        playerId: identity.playerId,
        name: identity.name || state.name,
        type: 'offline',
        match: null,
        previous: null,
        notify: false,
        changedAt: state.lastChangedAt
      })
    }
  }

  /**
   * 缺失时该判 offline 还是 unknown。
   *
   * 判定规则（与 presence-engine 的设计表逐行一致）：
   *   - complete=true → 全量快照，没看到就是真的不在 → offline；
   *   - complete=false 且覆盖范围未知 → 一律 unknown（最保守）；
   *   - complete=false 且玩家上次所在服务器**确实被本轮覆盖** → 该服务器看过了，
   *     人不在上面 → offline（这正是分片模式能安全判离线的唯一情形）；
   *   - complete=false 且该服务器未被覆盖 → unknown。
   */
  private resolveMissing(
    previousMatch: PresenceMatch | null,
    coverage: SnapshotCoverage
  ): { state: PresenceState; transition: 'offline' | 'unknown' } {
    if (!coverage.complete) {
      const covered = coverage.servers
      const address = previousMatch?.serverAddress
      if (!covered || !address || !isCoveredAddress(covered, address)) {
        return { state: 'unknown', transition: 'unknown' }
      }
    }
    return { state: 'offline', transition: 'offline' }
  }

  reset(): void {
    this.states.clear()
  }

  currentMatch(playerId: number): PresenceMatch | null {
    return this.states.get(playerId)?.matches[0] ?? null
  }

  /** 只读查询某玩家的当前状态；未知玩家返回 unknown。 */
  phaseOf(playerId: number): PresenceState {
    return this.states.get(playerId)?.state ?? 'unknown'
  }
}

/** 覆盖集合按规范化键比较：容忍大小写与端口写法差异，避免漏判覆盖而误判离线。 */
function isCoveredAddress(covered: ReadonlySet<string>, address: string): boolean {
  if (covered.has(address)) {
    return true
  }
  const normalized = toServerKey(address)
  if (!normalized) {
    return false
  }
  if (covered.has(normalized)) {
    return true
  }
  for (const entry of covered) {
    if (toServerKey(entry) === normalized) {
      return true
    }
  }
  return false
}

function serverAddressSetChanged(previous: PresenceMatch | null, next: PresenceMatch | null): boolean {
  if (!previous || !next) {
    return previous !== next
  }
  return previous.serverAddress !== next.serverAddress
}
