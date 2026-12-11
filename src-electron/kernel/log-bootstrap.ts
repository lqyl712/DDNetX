/**
 * 全局日志装配：把 console + 轮转文件两个 sink 组合成单一出口。
 *
 * 为什么单独一个文件：
 *   utils/logger.ts 被 50+ 处 import，它不能在构造时读文件系统（主进程启动早期还不该写盘）。
 *   这里提供 installLogSink()，由 AppContext 在 paths 就绪后调用一次，之后所有
 *   Logger 实例自动走同一个 sink —— 无需改动任何调用点。
 *
 * 装配前：Logger 只写 console（行为与改造前完全一致）。
 * 装配后：console + 文件双写，文件按天轮转、保留 7 天。
 */

import { RotatingFileSink } from './log-file'
import { consoleSink, type LogSink } from './log'

let installed: LogSink | null = null
let fileSink: RotatingFileSink | null = null

/** 当前生效的 sink；未装配时为 console（与旧行为一致）。 */
export function activeSink(): LogSink {
  return installed ?? consoleSink
}

/**
 * 装配日志出口：console + 文件。
 *
 * 幂等：重复调用只会替换文件 sink，不会叠加 console 输出。
 * 文件 sink 创建失败（目录不可写等）时降级为 console-only，不抛错。
 */
export function installLogSink(opts: { dir: string; prefix?: string; keepDays?: number; maxBytes?: number }): void {
  const file = new RotatingFileSink({
    dir: opts.dir,
    prefix: opts.prefix ?? 'ddnetx',
    keepDays: opts.keepDays ?? 7,
    maxBytes: opts.maxBytes ?? 5 * 1024 * 1024
  })
  fileSink = file
  installed = {
    write(line: string): void {
      // 两个 sink 各自容错；任一失败不影响另一路。
      try {
        consoleSink.write(line)
      } catch {
        // console 写失败极少见，忽略。
      }
      try {
        file.write(line)
      } catch {
        // RotatingFileSink 内部已 catch，这里再兜一层。
      }
    }
  }
}

/** 清理过期日志文件（启动时 + 每日调用）。 */
export function sweepLogFiles(): void {
  try {
    fileSink?.sweep()
  } catch {
    // 清理失败不影响运行。
  }
}

/** 是否已装配文件日志（供诊断页显示）。 */
export function isLogSinkInstalled(): boolean {
  return installed !== null
}
