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
 */

import { Logger } from '../utils/logger'
import { locateLogFile } from '../collector/game-log/locator'
import { LogTailer } from '../collector/game-log/tail'
import { GameLogParser } from '../collector/game-log/parser'
import type { GameEvent } from '../collector/game-log/parser'
import { createProcessProbe, type ProcessProbe } from '../platform/win32/process-probe'
import type { ChatLogService } from './ChatLog'
import type { AppPaths } from './Paths'
import type { SettingsService } from './Settings'

import type { GameLogStatus } from '@shared/contracts'

/** 一批日志行解析后的统计，用于诊断「日志格式变了」。 */
type LogIngestStats = GameLogStatus['stats']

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
    lastAt: null
  }
  private lastError: string | null = null

  constructor(
    private readonly options: GameLogServiceOptions,
    private readonly chatLog: ChatLogService,
    private readonly paths: AppPaths,
    private readonly settings: SettingsService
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
      // clientVersion 从 ddnet-info.json 取不到时传 null，parser 会退到 v20 基线规则
      this.parser = new GameLogParser(null)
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
      } else if (event.kind === 'unknown') {
        this.stats.unknown += 1
      } else {
        this.stats.events += 1
        if (event.kind === 'map-change') {
          // parser 已更新 lastMap，这里无需重复
        }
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

  private recordError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    this.lastError = message
    this.logger.warn('日志管线异常', message)
  }
}
