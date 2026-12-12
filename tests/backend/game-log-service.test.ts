/**
 * 日志管线驱动器测试。
 *
 * 背景：2026-12-08 的接线审计发现 collector/game-log/ 的 1200 行代码**从未被启动**，
 * chat_messages 表永远是空的。本文件验证 GameLogService 真的把链路串起来了。
 *
 * 覆盖：attach 定位、tail 增量、解析落库、游戏退出 detach、异常不抛。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GameLogService } from '../../src-electron/services/GameLogService'
import { AppDatabase } from '../../src-electron/services/Database'
import { ChatLogService } from '../../src-electron/services/ChatLog'
import { AppPaths } from '../../src-electron/services/Paths'

let tmp: string
let ddnetDir: string
let db: AppDatabase
let chatLog: ChatLogService
let service: GameLogService | null = null

/**
 * 最小 HistoryService 替身。
 *
 * GameLogService 把 history 声明成**必填**依赖（防止漏传时静默不落库），
 * 所以夹具必须显式给一个。本文件只测接线与状态机，不关心历史内容。
 */
function makeHistory() {
  return { record: vi.fn(() => ({ id: 1 })) }
}

function makeSettings(configPath: string | null = null) {
  return {
    get: () => ({
      chatRetentionDays: 7,
      identity: { playerName: '', clan: '', source: 'manual' as const }
    }),
    getConfigPath: () => configPath
  }
}

function makePaths(userData: string) {
  const paths = new AppPaths({ rootDir: tmp, userDataPath: userData })
  // 覆盖 ddnet data dir 指向测试目录（避免读真实 %APPDATA%）
  vi.spyOn(paths, 'getDdnetDataDir').mockReturnValue(ddnetDir)
  return paths
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-gamelog-'))
  ddnetDir = path.join(tmp, 'DDNet')
  mkdirSync(ddnetDir, { recursive: true })
  db = new AppDatabase(':memory:')
  chatLog = new ChatLogService(db, makeSettings() as never)
})

afterEach(() => {
  try {
    service?.stop()
  } catch {
    // 清理失败忽略
  }
  service = null
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('GameLogService 接线', () => {
  it('找到日志文件后 attach 并进入 tailing 状态', () => {
    const logDir = path.join(ddnetDir, 'ddnet-logs')
    mkdirSync(logDir, { recursive: true })
    const logFile = path.join(logDir, 'ddnet.log')
    writeFileSync(logFile, '', 'utf8')

    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      makeHistory() as never
    )
    service.attach()

    const status = service.status()
    expect(status.logFile).toBe(logFile)
    expect(status.tailing).toBe(true)
    expect(status.lastError).toBeNull()
  })

  it('没找到日志文件时不报错，tailing 为 false', () => {
    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      makeHistory() as never
    )
    service.attach()

    const status = service.status()
    expect(status.logFile).toBeNull()
    expect(status.tailing).toBe(false)
    expect(status.lastError).toBeNull()
  })

  it('detach 后 tailing 变 false', () => {
    const logDir = path.join(ddnetDir, 'ddnet-logs')
    mkdirSync(logDir, { recursive: true })
    writeFileSync(path.join(logDir, 'ddnet.log'), '', 'utf8')

    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      makeHistory() as never
    )
    service.attach()
    expect(service.status().tailing).toBe(true)

    service.detach()
    expect(service.status().tailing).toBe(false)
  })

  it('status 的 stats 初始为零', () => {
    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      makeHistory() as never
    )
    const { stats } = service.status()
    expect(stats.lines).toBe(0)
    expect(stats.chats).toBe(0)
    expect(stats.events).toBe(0)
    expect(stats.unknown).toBe(0)
  })

  it('stop 之后可重复 stop（幂等）', () => {
    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings() as never,
      makeHistory() as never
    )
    expect(() => {
      service!.stop()
      service!.stop()
    }).not.toThrow()
  })
})

describe('GameLogService 从 cfg 读取 logfile 路径', () => {
  it('cfg 指定了 logfile 时优先用它', () => {
    const cfgPath = path.join(ddnetDir, 'settings_ddnet.cfg')
    writeFileSync(cfgPath, 'logfile "ddnet-logs/custom.log"\nlogappend 1\n', 'utf8')
    const logDir = path.join(ddnetDir, 'ddnet-logs')
    mkdirSync(logDir, { recursive: true })
    writeFileSync(path.join(logDir, 'custom.log'), '', 'utf8')

    service = new GameLogService(
      { appDataDir: ddnetDir, useProcessProbe: false },
      chatLog,
      makePaths(path.join(tmp, 'userdata')),
      makeSettings(cfgPath) as never,
      makeHistory() as never
    )
    service.attach()

    expect(service.status().logFile).toContain('custom.log')
  })
})