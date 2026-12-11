/**
 * 逻辑时钟：为快照版本号提供单调递增计数。
 * 不依赖 Date，纯内存状态，便于测试与复现。
 */
export class LogicalClock {
  private value = 0

  /** 取下一个版本号，从 1 开始且严格递增。 */
  now(): number {
    this.value += 1
    return this.value
  }

  /**
   * 观察到外部版本号（例如从磁盘恢复的快照版本）后推进本地计数。
   * 只前进不回退：传入值不大于当前值时忽略。
   */
  observe(v: number): void {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return
    }
    const next = Math.floor(v)
    if (next > this.value) {
      this.value = next
    }
  }

  /** 查看当前版本号，不推进。 */
  peek(): number {
    return this.value
  }
}
