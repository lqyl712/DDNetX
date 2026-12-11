/**
 * Presence 刷新调度器：定时器、单飞（in-flight 复用）与 force 语义。
 *
 * 从 Presence.ts 抽出的职责（原 :425-493 的 timer / refreshPromise / refresh 包装）。
 *
 * 三条硬约束，逐条对应一个真实 bug：
 *
 * 1. **单飞**：后台定时器与用户手动刷新可能同时触发。两个请求并发拉 servers.json
 *    会让流量翻倍（E1 实测 792 MB/h 的成因之一），因此同一时刻只允许一个在跑，
 *    后来的非 force 请求直接复用前一个的 promise。
 *
 * 2. **force 不得被非 force 的 in-flight 吞掉**：用户点「刷新」的语义是「现在就要最新数据」。
 *    若此时后台恰好有一个非 force 请求在跑（会命中 TTL 缓存），直接复用它的 promise
 *    等于把用户的操作静默降级成缓存命中——界面看起来刷新了，实际拿到的是旧数据。
 *    正确行为是：等当前请求结束，再以 force 重新跑一次，并把**那一次**的结果返回。
 *
 * 3. **force 可被 force 复用**：若 in-flight 本身就是 force 请求，它已经满足「绕过缓存」，
 *    再排队一次只是白白多一轮流量，直接复用。
 */
import { Logger } from '../utils/logger'
import type { PresenceSnapshot } from '@shared/contracts'

/** 调度器只需要「跑一轮刷新」这个能力，不需要知道 PresenceService 的存在。 */
export type PresenceRefreshRunner = (options: { force: boolean }) => Promise<PresenceSnapshot>

/** 后台刷新失败的上报回调（由 Service 接到 sync-progress 事件）。 */
export type PresenceRefreshErrorReporter = (error: unknown) => void

interface ActiveRun {
  promise: Promise<PresenceSnapshot>
  force: boolean
}

export class PresenceRefreshScheduler {
  private readonly logger = new Logger('PresenceRefreshScheduler')
  private timer: NodeJS.Timeout | null = null
  private active: ActiveRun | null = null
  /** 已排队等待 in-flight 结束的 force 请求；同一时刻最多一个。 */
  private queuedForce: Promise<PresenceSnapshot> | null = null

  constructor(
    private readonly run: PresenceRefreshRunner,
    private readonly reportError: PresenceRefreshErrorReporter = () => undefined
  ) {}

  /** 是否有刷新正在进行（诊断/测试用）。 */
  get inFlight(): boolean {
    return this.active !== null
  }

  /** 定时器是否在跑。 */
  get running(): boolean {
    return this.timer !== null
  }

  /**
   * 启动周期刷新。重复调用会替换定时器并重置间隔，但不打断正在进行的请求。
   * 首次立即触发一次（与旧行为一致：启动即刷新，不等第一个间隔）。
   */
  start(intervalMs = 30_000): void {
    this.stop()
    this.trigger()
    const interval = Number.isFinite(intervalMs) && intervalMs > 0 ? Math.trunc(intervalMs) : 30_000
    this.timer = setInterval(() => this.trigger(), interval)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * 刷新入口。
   *
   * 返回值的语义（重要，调用方依赖）：
   *   - force=false 且已有请求在跑 → 返回那个请求的 promise（单飞）；
   *   - force=true 且已有 force 请求在跑 → 返回那个请求（已经绕过缓存，无需重跑）；
   *   - force=true 且已有非 force 请求在跑 → 返回**排队后的 force 请求**，
   *     它在前一个结束后才发起，因此结果一定来自 force 那次；
   *   - 无请求在跑 → 立即发起。
   */
  refresh(options: { force?: boolean } = {}): Promise<PresenceSnapshot> {
    const force = options.force === true

    // 已经有一个排队的 force：无论本次是不是 force，都等它（它一定比当前 in-flight 新）。
    if (this.queuedForce) {
      return this.queuedForce
    }

    const active = this.active
    if (active) {
      if (!force || active.force) {
        return active.promise
      }
      // 关键修复：不能直接返回 active.promise（那是非 force 的缓存命中结果）。
      const queued = active.promise
        // 前一个请求失败不影响本次 force：用户要的是「再试一次」。
        .catch(() => undefined)
        .then(() => this.launch(true))
      this.queuedForce = queued
      void queued.then(
        () => {
          if (this.queuedForce === queued) {
            this.queuedForce = null
          }
        },
        () => {
          if (this.queuedForce === queued) {
            this.queuedForce = null
          }
        }
      )
      return queued
    }

    return this.launch(force)
  }

  /** 后台触发：错误只上报，绝不冒泡成 unhandledRejection。 */
  private trigger(): void {
    void this.refresh({ force: false }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.error('presence 刷新失败', error)
      this.reportError(error instanceof Error ? error : new Error(message))
    })
  }

  /** 真正发起一次请求，并把它登记为 in-flight。 */
  private launch(force: boolean): Promise<PresenceSnapshot> {
    const raw = this.run({ force })
    const record: ActiveRun = { promise: raw, force }
    this.active = record

    const settle = (): void => {
      if (this.active === record) {
        this.active = null
      }
    }

    // 用 then 的两种分支而不是 finally：finally 会吞掉原始错误类型（这里不需要但保持一致）。
    const wrapped = raw.then(
      (snapshot) => {
        settle()
        return snapshot
      },
      (error: unknown) => {
        settle()
        throw error
      }
    )
    record.promise = wrapped
    return wrapped
  }
}
