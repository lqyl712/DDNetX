/**
 * M0-7 进程探测（P1 能力）。
 *
 * 边界：只查进程是否存在，不注入、不读内存、不挂钩。
 * 手段：tasklist 逐名过滤（`/FI "IMAGENAME eq DDNet.exe"`），
 *       绝不跑全量 tasklist（几千行输出），也绝不调用 wmic（Win11 已移除）。
 *
 * 设计与约束：
 * - 结果缓存 2s：同一时刻多个调用者复用同一个 promise，避免高频 spawn。
 * - 探测失败（EPERM / 超时 / 输出无法解析）不抛错，沿用上一次已知状态。
 * - 非 Windows 平台恒返回 false，start() 不装定时器。
 */
import { exec as nodeExec } from 'node:child_process'

export type Unsubscribe = () => void

export interface ProcessProbe {
  /** 游戏进程是否在运行。永不 reject。 */
  isRunning(): Promise<boolean>
  /** 订阅"游戏启动"事件（状态由 false/null 变为 true 时触发一次）。 */
  onStart(cb: () => void): Unsubscribe
  /** 订阅"游戏退出"事件（状态由 true 变为 false 时触发一次）。 */
  onStop(cb: () => void): Unsubscribe
  /** 开始轮询，默认 2000ms。重复调用不会叠加定时器。 */
  start(intervalMs?: number): void
  /** 停止轮询。已订阅的回调保留，重新 start 后继续生效。 */
  stop(): void
}

export interface ProcessProbeOptions {
  /** 要探测的镜像名，默认 ['DDNet.exe', 'ddnet.exe']（Steam 版大小写不同）。 */
  names?: string[]
  /** 轮询间隔，默认 2000ms。 */
  intervalMs?: number
  /** 执行命令并返回 stdout 的注入点，默认走 child_process.exec；测试必须注入假实现。 */
  exec?: (cmd: string) => Promise<string>
  /** 平台，默认 process.platform；测试可注入以覆盖非 Windows 分支。 */
  platform?: NodeJS.Platform
  /** 结果缓存时长，默认 2000ms。 */
  cacheTtlMs?: number
  /** 单次 tasklist 调用超时，默认 4000ms；超时按探测失败处理。 */
  execTimeoutMs?: number
  /** 时间源，默认 Date.now；测试可注入。 */
  now?: () => number
}

export const DEFAULT_PROBE_NAMES = ['DDNet.exe', 'ddnet.exe']
const DEFAULT_INTERVAL_MS = 2000
const DEFAULT_CACHE_TTL_MS = 2000
const DEFAULT_EXEC_TIMEOUT_MS = 4000
const MAX_OUTPUT_BYTES = 256 * 1024

/** 默认执行器：包一层 Promise，带超时与输出上限，失败一律 reject。 */
function createDefaultExec(timeoutMs: number): (cmd: string) => Promise<string> {
  return (cmd: string) =>
    new Promise<string>((resolve, reject) => {
      nodeExec(
        cmd,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES },
        (error, stdout) => {
          if (error && !stdout) {
            reject(error)
            return
          }
          resolve(typeof stdout === 'string' ? stdout : String(stdout ?? ''))
        }
      )
    })
}

/** 拼 tasklist 命令：逐名过滤 + CSV + 无表头。名字里的引号会破坏过滤语法，直接剔除。 */
export function buildTasklistCommand(name: string): string {
  const safe = name.replace(/["\r\n]/g, '').trim()
  return 'tasklist /FI "IMAGENAME eq ' + safe + '" /FO CSV /NH'
}

/**
 * 解析 tasklist CSV 输出，判断是否真有该镜像名的行。
 *
 * 无匹配时 tasklist 打印一行提示（"INFO: No tasks are running..."）并退出，
 * 因此不能只看退出码或输出是否为空，必须逐行取第一个 CSV 字段比对镜像名。
 */
export function parseTasklistCsv(output: string, name: string): boolean {
  const target = name.trim().toLowerCase()
  if (!target) {
    return false
  }
  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('"')) {
      continue
    }
    const match = /^"([^"]*)"/.exec(line)
    if (!match) {
      continue
    }
    if (match[1].trim().toLowerCase() === target) {
      return true
    }
  }
  return false
}

export function createProcessProbe(opts: ProcessProbeOptions = {}): ProcessProbe {
  const platform = opts.platform ?? process.platform
  const rawNames = opts.names && opts.names.length > 0 ? opts.names : DEFAULT_PROBE_NAMES
  const names: string[] = []
  for (const raw of rawNames) {
    const name = String(raw ?? '').trim()
    // 只去掉完全重复的条目；DDNet.exe / ddnet.exe 保留两条（不同发行版镜像名），
    // 命中第一条即返回，不会双跑。
    if (name && !names.includes(name)) {
      names.push(name)
    }
  }

  const cacheTtlMs = Math.max(0, opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
  const defaultIntervalMs = Math.max(100, opts.intervalMs ?? DEFAULT_INTERVAL_MS)
  const now = opts.now ?? (() => Date.now())
  const exec = opts.exec ?? createDefaultExec(opts.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS)
  const isWindows = platform === 'win32'

  const startListeners = new Set<() => void>()
  const stopListeners = new Set<() => void>()

  let cacheValue: boolean | null = null
  let cacheAt = 0
  let inflight: Promise<boolean> | null = null

  let timer: ReturnType<typeof setInterval> | null = null
  let lastState: boolean | null = null
  let ticking = false

  function emit(listeners: Set<() => void>): void {
    // 先复制：回调里取消订阅不影响本次派发；单个回调抛错也不打断其余回调。
    for (const cb of Array.from(listeners)) {
      try {
        cb()
      } catch {
        // 订阅方的异常不允许打断探测循环。
      }
    }
  }

  async function probeOne(name: string): Promise<boolean> {
    try {
      const output = await exec(buildTasklistCommand(name))
      return parseTasklistCsv(output, name)
    } catch {
      // EPERM / 超时 / 命令不存在：都按"本次探测失败"处理，不抛错。
      // 失败与"确认不存在"在探测语义上等价——都不是在运行，结果同为 false，
      // 且照样写入 2s 缓存，避免一台没装 DDNet 的机器每次调用都 spawn 一次。
      return false
    }
  }

  /** 逐名探测，第一个命中即返回 true；全部失败时按"未运行"处理（不抛错）。 */
  async function probeAll(): Promise<boolean> {
    for (const name of names) {
      const result = await probeOne(name)
      if (result === true) {
        return true
      }
    }
    return false
  }

  async function isRunning(): Promise<boolean> {
    if (!isWindows) {
      return false
    }
    if (cacheValue !== null && now() - cacheAt < cacheTtlMs) {
      return cacheValue
    }
    if (!inflight) {
      const promise = probeAll()
      inflight = promise
      // 无论成功失败都缓存：探测失败也按 false 缓存，
      // 否则一台没装 DDNet 的机器会被每次调用都 spawn 一次 tasklist。
      void promise.then(
        (value) => {
          inflight = null
          cacheValue = value
          cacheAt = now()
        },
        () => {
          inflight = null
          cacheValue = false
          cacheAt = now()
        }
      )
    }
    return await inflight
  }

  async function tick(): Promise<void> {
    if (ticking) {
      return
    }
    ticking = true
    try {
      const running = await isRunning()
      if (lastState === null) {
        lastState = running
        if (running) {
          emit(startListeners)
        }
        return
      }
      if (running === lastState) {
        return
      }
      lastState = running
      emit(running ? startListeners : stopListeners)
    } catch {
      // isRunning 内部已兜底，这里再兜一层，定时器回调绝不冒泡。
    } finally {
      ticking = false
    }
  }

  return {
    isRunning,
    onStart(cb: () => void): Unsubscribe {
      startListeners.add(cb)
      return () => {
        startListeners.delete(cb)
      }
    },
    onStop(cb: () => void): Unsubscribe {
      stopListeners.add(cb)
      return () => {
        stopListeners.delete(cb)
      }
    },
    start(intervalMs?: number): void {
      if (!isWindows) {
        return
      }
      const period = Math.max(100, intervalMs ?? defaultIntervalMs)
      if (timer !== null) {
        clearInterval(timer)
      }
      timer = setInterval(() => {
        void tick()
      }, period)
      // 立刻探测一次，捕捉"应用启动时游戏已经在跑"的情况。
      void tick()
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
  }
}
