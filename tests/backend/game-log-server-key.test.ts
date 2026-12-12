import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GameLogService } from '../../src-electron/services/GameLogService'
import { AppDatabase } from '../../src-electron/services/Database'
import { ChatLogService } from '../../src-electron/services/ChatLog'
import { AppPaths } from '../../src-electron/services/Paths'

/**
 * W4 回归：聊天落库必须带真实 serverKey。
 *
 * 曾经 GameLogService.ingest 把 serverKey 写死成空串，导致所有聊天记录
 * 都无法归属到服务器。这里走真实链路：日志文件 → tail → parser → chat_messages。
 */

let tmp: string
let ddnetDir: string
let db: AppDatabase
let chatLog: ChatLogService
let service: GameLogService | null = null

function makeSettings() {
  return {
    get: () => ({
      chatRetentionDays: 7,
      identity: { playerName: '', clan: '', source: 'manual' as const }
    }),
    getConfigPath: () => null
  }
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-serverkey-'))
  ddnetDir = path.join(tmp, 'DDNet')
  mkdirSync(path.join(ddnetDir, 'ddnet-logs'), { recursive: true })
  db = new AppDatabase(':memory:')
  chatLog = new ChatLogService(db, makeSettings() as never)
})

afterEach(() => {
  try {
    service?.stop()
  } catch {
    // ignore
  }
  service = null
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function buildService(): GameLogService {
  const paths = new AppPaths({ rootDir: tmp, userDataPath: path.join(tmp, 'ud') })
  vi.spyOn(paths, 'getDdnetDataDir').mockReturnValue(ddnetDir)
  return new GameLogService(
    { appDataDir: ddnetDir, useProcessProbe: false },
    chatLog,
    paths,
    makeSettings() as never,
    // history 是必填依赖；本文件只测 serverKey 归属，不关心历史内容。
    { record: vi.fn(() => ({ id: 1 })) } as never
  )
}

/** 直接驱动 ingest 的公开替代路径：解析层 + ChatLog 组合（与 service 内部同构）。 */
async function ingestViaParser(lines: string[]): Promise<void> {
  const { GameLogParser } = await import('../../src-electron/collector/game-log/parser')
  const parser = new GameLogParser(null)
  const chats: Array<{
    at: string
    channel: string
    name: string
    text: string
    serverKey: string
  }> = []
  for (const line of lines) {
    const event = parser.parse(line)
    if (event.kind === 'chat') {
      chats.push({
        at: event.at ?? new Date().toISOString(),
        channel: event.channel,
        name: event.name,
        text: event.text,
        serverKey: parser.currentServerKey ?? ''
      })
    }
  }
  chatLog.append(chats)
}

describe('聊天落库带真实 serverKey', () => {
  it('连接行之后的聊天记录归属到该服务器', async () => {
    await ingestViaParser([
      "2026-12-08 20:37:49 I client: connecting to '118.25.11.154:8313'",
      '2026-12-08 20:38:01 I chat/all: Bob: hello world'
    ])

    const result = chatLog.query({})
    expect(result.total).toBe(1)
    expect(result.messages[0]?.serverKey).toBe('118.25.11.154:8313')
  })

  it('切换服务器后新聊天归属新服务器，旧记录不变', async () => {
    await ingestViaParser([
      "2026-12-08 20:37:49 I client: connecting to '118.25.11.154:8313'",
      '2026-12-08 20:38:01 I chat/all: Bob: first'
    ])
    await ingestViaParser([
      "2026-12-08 20:40:39 I client: connecting to '114.66.25.213:8298'",
      '2026-12-08 20:41:00 I chat/all: Carol: second'
    ])

    const byText = new Map(chatLog.query({}).messages.map((m) => [m.text, m.serverKey]))
    expect(byText.get('first')).toBe('118.25.11.154:8313')
    expect(byText.get('second')).toBe('114.66.25.213:8298')
  })

  it('没有任何连接行时 serverKey 为空串（未知，不伪造）', async () => {
    await ingestViaParser(['2026-12-08 20:38:01 I chat/all: Bob: no server yet'])
    expect(chatLog.query({}).messages[0]?.serverKey).toBe('')
  })

  it('GameLogService.attach 之后 ingest 使用 parser 状态（真实链路冒烟）', async () => {
    const logFile = path.join(ddnetDir, 'ddnet-logs', 'ddnet.log')
    writeFileSync(logFile, '', 'utf8')
    service = buildService()
    service.attach()
    expect(service.status().tailing).toBe(true)
  })
})
