/**
 * 日志管线驱动器——把「进程探测 → 定位日志 → 增量 tail → 解析 → 落库」串起来。
 *
 * 为什么需要这一层：
 *   collector/game-log/ 里的 locator / tail / parser 都是纯组件（各自有 100+ 测试），
 *   但 2026-12-08 的接线审计发现**没有任何东西启动它们**——写了 1200 行代码，
 *   产品里一次都没跑过。这个类就是那个缺失的启动点。
 *
 * 生命周期：
 *   游戏未运行 → 只轮询进程（2s），不开 tail
 *   游戏运行且找到日志 → 开 tail，按批解析
 *   游戏退出 → 停 tail，等下次启动
 *   日志文件消失/轮转 → tail 自己处理，本层不介入
 *
 * 设计约束：
 *   - 主进程唯一写入者（chatLog 只由本层写入）
 *   - 解析失败不丢数据：未匹配行计入 unknownCount，便于诊断
 *   - 任何异常不抛出（catch + 日志），日志管线坏掉不能拖垮应用
 *
 * 落库范围（2026-12-11 扩展）：
 *   chat   → chat_messages（原有）
 *   join   → presence_events(type='online')
 *   leave  → presence_events(type='offline')
 *   finish → presence_events(type='finish') + finish_events（由 HistoryService 联动写入）
 *
 * 为什么 join/leave 必须落库：它们此前只 `stats.events += 1` 就丢了，
 * 于是「好友动态」只能靠 presence 轮询（几十秒级、还受 master 覆盖不足影响），
 * 而日志里其实有**实时、准确**的进服/离服事实。两条数据源互补，缺一不可。
 *
 * 去重：同一 (kind, name, serverKey) 在 5 秒内重复出现只记一次。
 * 原因不是洁癖——日志轮转/重新 attach 会重放文件尾部，同一行可能被喂两遍；
 * 不去重就会在好友动态里出现「同一个人连续进服两次」这种假事件。
 */

import fs from 'node:fs'
import path from 'node:path'
import { Logger } from '../utils/logger'
import { locateLogFile } from '../collector/game-log/locator'
import { LogTailer } from '../collector/game-log/tail'
import { GameLogParser } from '../collector/game-log/parser'
import type { GameEvent } from '../collector/game-log/parser'
import { createProcessProbe, type ProcessProbe } from '../platform/win32/process-probe'
import type { ChatLogService } from './ChatLog'
import type { HistoryService } from './History'
import type { AppPaths } from './Paths'
import type { SettingsService } from './Settings'

import type { GameLogStatus } from '@shared/contracts'

/** 一批日志行解析后的统计，用于诊断「日志格式变了」。 */
type LogIngestStats = GameLogStatus['stats']

/** 进服/离服/完成去重窗口：同一 (kind, name, serverKey) 在此窗口内只记一次。 */
const EVENT_DEDUPE_WINDOW_MS = 5_000

/** 去重表条目上限；超过就先清过期项，仍超限则整体清空（宁可多记，不可泄漏内存）。 */
const EVENT_DEDUPE_MAX_ENTRIES = 200

/**
 * 去重键分隔符：NUL。
 *
 * 用 String.fromCharCode(0) 而不是字面量转义，是因为项目规范禁止源码里出现
 * Unicode 转义序列（scripts/check-unicode.mjs 会把它们判成 P1）。
 * NUL 不可能出现在玩家名或 host:port 里，拼键不会产生歧义。
 */
const DEDUPE_KEY_SEPARATOR = String.fromCharCode(0)

export interface GameLogServiceOptions {
  /** 客户端数据目录（%APPDATA%/DDNet）。 */
  appDataDir: string
  /** 进程探测轮询间隔，默认 2000ms。 */
  probeIntervalMs?: number
  /** 是否启用进程探测驱动（测试可关）。 */
  useProcessProbe?: boolean
}

export class GameLogService {
  private readonly logger = new Logger('GameLogService')
  private readonly probe: ProcessProbe | null
  private tailer: LogTailer | null = null
  private parser: GameLogParser | null = null
  private logFile: string | null = null
  private gameRunning = false
  private readonly stats: LogIngestStats = {
    lines: 0,
    chats: 0,
    events: 0,
    unknown: 0,
    lastAt: null,
    joins: 0,
    leaves: 0,
    finishes: 0
  }
  private lastError: string | null = null
  /** 去重表：key = `${kind}\0${name}\0${serverKey}`，value = 上次落库的墙钟毫秒。 */
  private readonly recentEvents = new Map<string, number>()

  constructor(
    private readonly options: GameLogServiceOptions,
    private readonly chatLog: ChatLogService,
    private readonly paths: AppPaths,
    private readonly settings: SettingsService,
    /**
     * 历史事件写入（join/leave/finish 落 presence_events）。
     *
     * **必填**，不是可选。曾经声明成 `history?:` 以兼容 4 参数的测试夹具，
     * 代价是「AppContext 忘传」这种事故没有任何编译期信号：
     * joins/leaves/finishes 三个计数照常累加，历史却一条都不落库，
     * 排查时会一路怀疑解析器和 SQL，而真正的原因是一个漏传的参数。
     * 宁可让测试夹具多写一行 fake，也不要留这种静默失败。
     */
    private readonly history: HistoryService
  ) {
    this.probe = options.useProcessProbe === false
      ? null
      : createProcessProbe({ intervalMs: options.probeIntervalMs ?? 2000 })
    if (this.probe) {
      this.probe.onStart(() => {
        this.gameRunning = true
        // 游戏刚启动：重新定位日志（可能这次启动才写出第一行）
        this.attach()
      })
      this.probe.onStop(() => {
        this.gameRunning = false
        this.detach()
      })
    }
  }

  /** 启动：开进程探测 + 尝试立即 attach（游戏可能已经在跑）。 */
  start(): void {
    this.probe?.start()
    // 游戏可能已经在跑（探测定时器还没触发第一次），先同步查一次
    if (this.probe) {
      void this.probe
        .isRunning()
        .then((running) => {
          this.gameRunning = running
          if (running) {
            this.attach()
          }
        })
        .catch((error: unknown) => this.recordError(error))
    } else {
      // 无探测（测试/非 Windows）：直接尝试 attach
      this.attach()
    }
  }

  stop(): void {
    this.detach()
    this.probe?.stop()
  }

  /** 供 IPC 查询状态。 */
  status(): GameLogStatus {
    return {
      gameRunning: this.gameRunning,
      logFile: this.logFile,
      tailing: this.tailer !== null,
      stats: { ...this.stats },
      lastError: this.lastError
    }
  }

  /**
   * 手动 attach（也用于测试）。
   * 定位日志 → 建 parser/tailer → 开始增量读。
   * 定位失败不算错误（游戏没开/没写首行是常态）。
   */
  attach(): void {
    if (this.tailer) {
      return
    }
    try {
      const located = locateLogFile({
        appDataDir: this.options.appDataDir,
        cfgPath: this.settings.getConfigPath() ?? undefined
      })
      if (!located.found) {
        return
      }
      this.logFile = located.path
      // 客户端主版本号只在 attach 时读一次：它是「日志格式变了」的唯一线索，
      // 但读文件是 IO，不能放在每批行的热路径上。
      // 取不到时传 null，parser 退到 v20 基线规则（与改动前一致）。
      this.parser = new GameLogParser(readClientVersion(this.options.appDataDir))
      this.tailer = new LogTailer(located.path)
      this.tailer.start((lines) => this.ingest(lines))
      this.logger.info('日志管线已启动', { file: located.path, source: located.source })
    } catch (error) {
      this.recordError(error)
    }
  }

  /** 停止 tail（游戏退出或应用关闭）。保留 parser 状态以便重连。 */
  detach(): void {
    if (!this.tailer) {
      return
    }
    try {
      this.tailer.stop()
    } catch (error) {
      this.recordError(error)
    }
    this.tailer = null
    this.logFile = null
  }

  /**
   * 处理一批新增行：解析 → 分类 → 聊天落库。
   *
   * 这是管线唯一的写入点。解析异常逐行隔离，不让一行坏数据毁掉整批。
   */
  private ingest(lines: string[]): void {
    if (!this.parser || lines.length === 0) {
      return
    }
    this.stats.lines += lines.length

    const chats: Array<{
      at: string
      channel: 'all' | 'team' | 'whisper' | 'server' | 'client'
      name: string
      text: string
      serverKey: string
    }> = []

    for (const line of lines) {
      let event: GameEvent
      try {
        event = this.parser.parse(line)
      } catch (error) {
        this.stats.unknown += 1
        this.recordError(error)
        continue
      }

      if (event.kind === 'chat') {
        this.stats.chats += 1
        chats.push({
          at: event.at ?? new Date().toISOString(),
          channel: event.channel,
          name: event.name,
          text: event.text,
          // 真实 serverKey 来自 parser 的跨行状态（'connecting to ...' / 'server: ...'）。
          // 这里曾经写死空串，导致所有聊天记录都归属不明（W4）。
          // parser 还没见过连接行时为 null，落库为空串（语义：未知，不是伪造）。
          serverKey: this.parser.currentServerKey ?? ''
        })
        if (event.at) {
          this.stats.lastAt = event.at
        }
        continue
      }

      if (event.kind === 'unknown') {
        this.stats.unknown += 1
        continue
      }

      this.stats.events += 1
      if (event.kind === 'map-change') {
        // parser 已更新 lastMap，这里无需重复
        continue
      }

      // join / leave / finish 落历史（为「好友动态」提供实时数据源）。
      // 只处理这三类：spectator / self-join 既不是玩家上线也不是离线，
      // 落库反而会污染好友动态（观战者被当成离线是典型的假事件）。
      if (event.kind === 'join') {
        this.stats.joins = (this.stats.joins ?? 0) + 1
        this.recordHistoryEvent('join', event.name, event.at)
      } else if (event.kind === 'leave') {
        this.stats.leaves = (this.stats.leaves ?? 0) + 1
        this.recordHistoryEvent('leave', event.name, event.at)
      } else if (event.kind === 'finish') {
        this.stats.finishes = (this.stats.finishes ?? 0) + 1
        this.recordHistoryEvent('finish', event.name, event.at, {
          map: event.map ?? this.parser.currentMap ?? '',
          timeMs: event.timeMs
        })
      }
    }

    if (chats.length === 0) {
      return
    }

    try {
      this.chatLog.append(chats)
    } catch (error) {
      this.recordError(error)
    }
  }

  /**
   * 把 join / leave / finish 落成一条历史事件。
   *
   * 全部包在 try/catch 里：日志管线坏掉不能拖垮应用（本文件的头号设计约束）。
   * history 是构造期必填依赖，这里不再判空 —— 判空会把「漏传依赖」伪装成「功能未启用」。
   */
  private recordHistoryEvent(
    kind: 'join' | 'leave' | 'finish',
    name: string,
    at: string | undefined,
    extra: { map: string; timeMs: number } | null = null
  ): void {
    const serverKey = this.parser?.currentServerKey ?? ''
    if (this.isDuplicate(kind, name, serverKey)) {
      return
    }

    try {
      if (kind === 'finish') {
        // 地图名去掉外层引号：真实广播是 `map changed to "Kobra 4"`，
        // 带着引号落库会让 finish 事件按地图分组时永远对不上地图库里的名字。
        const map = stripSurroundingQuotes(extra?.map ?? '')
        const timeMs = extra?.timeMs ?? 0
        this.history.record({
          playerName: name,
          type: 'finish',
          serverAddress: serverKey,
          serverName: '',
          map,
          // finish_events 的 event_key 是唯一索引：不带它就靠 `name:map:createdAt` 拼，
          // 而 createdAt 是墙钟，同一局重放会被当成两次完成。这里显式给一个稳定键。
          payload: { timeMs, time: timeMs, timestamp: finishTimestampOf(at), eventKey: `log-finish:${serverKey}:${name}:${map}:${at ?? ''}` }
        })
      } else {
        this.history.record({
          playerName: name,
          type: kind === 'join' ? 'online' : 'offline',
          serverAddress: serverKey,
          serverName: '',
          map: this.parser?.currentMap ?? ''
        })
      }
    } catch (error) {
      this.recordError(error)
    }
  }

  /**
   * 5 秒窗口内的同一 (kind, name, serverKey) 视为重复。
   *
   * 只用于 join/leave/finish —— 聊天不去重（玩家真的可能连发同一句）。
   * 条目数超过上限时先清过期项；仍超限就整体清空：去重表只是「少记几条假事件」的优化，
   * 绝不能因为它自己无限增长而变成内存泄漏。
   */
  private isDuplicate(kind: string, name: string, serverKey: string): boolean {
    const now = Date.now()
    const key = kind + DEDUPE_KEY_SEPARATOR + name + DEDUPE_KEY_SEPARATOR + serverKey
    const last = this.recentEvents.get(key)
    if (last !== undefined && now - last < EVENT_DEDUPE_WINDOW_MS) {
      return true
    }
    if (this.recentEvents.size >= EVENT_DEDUPE_MAX_ENTRIES) {
      for (const [entryKey, timestamp] of this.recentEvents) {
        if (now - timestamp >= EVENT_DEDUPE_WINDOW_MS) {
          this.recentEvents.delete(entryKey)
        }
      }
      if (this.recentEvents.size >= EVENT_DEDUPE_MAX_ENTRIES) {
        this.recentEvents.clear()
      }
    }
    this.recentEvents.set(key, now)
    return false
  }

  private recordError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    this.lastError = message
    this.logger.warn('日志管线异常', message)
  }
}

/**
 * 读取 DDNet 客户端主版本号（来自 %APPDATA%/DDNet/ddnet-info.json 的 version 字段）。
 *
 * 真实取值形如 `"20.2.1"`，也可能形如 `"0.6, 20.2.1 xxx"` —— 后者是客户端把
 * 协议版本与客户端版本写在一起的历史遗留格式。两种情况都取**第一个连续数字串**。
 *
 * 任何失败（文件不存在 / JSON 损坏 / 无 version / 无数字）都返回 null，
 * parser 会退到 v20 基线规则 —— 解析不因版本未知而停摆，这是既有契约。
 */
export function readClientVersion(appDataDir: string): string | null {
  try {
    const text = fs.readFileSync(path.join(appDataDir, 'ddnet-info.json'), 'utf8')
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const raw = (parsed as Record<string, unknown>).version
    if (typeof raw !== 'string') {
      return null
    }
    const matched = /\d+/.exec(raw)
    return matched ? matched[0] : null
  } catch {
    return null
  }
}

/** 去掉成对的外层引号（双引号或单引号）；没有成对引号时原样返回。 */
function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length < 2) {
    return trimmed
  }
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * 日志时间戳（'YYYY/MM/DD HH:MM:SS' 或 ISO）→ Unix 秒；解析不出来给 0。
 *
 * finish_events.timestamp 是「秒」，HistoryService 会直接 Number() 它，
 * 传毫秒会让整张表的时间轴差三个数量级。
 */
function finishTimestampOf(at: string | undefined): number {
  if (!at) {
    return 0
  }
  const parsed = Date.parse(at.includes('T') ? at : at.replace(/-/g, '/'))
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0
}
