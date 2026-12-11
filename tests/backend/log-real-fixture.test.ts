/**
 * 用**真实日志 fixture** 校准解析器（不是手写臆测样本）。
 *
 * fixture 来源：本机 %APPDATA%/DDNet/ddnet-logs/ddnet.log 的真实片段，
 * 玩家名已脱敏成 NAME，其余字节原样保留（含 MOTD 的框线、emoji 星号、中文）。
 *
 * 这套断言的价值在于：外壳正则、`*** ` 剥离、chat 只切第一个 ": "、
 * leave 括号可选——任何一条写错，fixture 都会立刻红。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { V22_RULESET, parseEnvelope, parseLine } from '../../src-electron/collector/game-log/parser'
import type { GameEvent } from '../../src-electron/collector/game-log/parser'

const FIXTURE = path.join(__dirname, 'fixtures', 'ddnet-log-real.txt')

function fixtureLines(): string[] {
  return readFileSync(FIXTURE, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
}

const LINES = fixtureLines()
const EVENTS = LINES.map((line) => ({ line, envelope: parseEnvelope(line), event: parseLine(line, V22_RULESET) }))

function eventsOf(system: string): GameEvent[] {
  return EVENTS.filter((row) => row.envelope?.system === system).map((row) => row.event)
}

describe('真实日志 fixture：外壳解析', () => {
  it('fixture 非空且全部剥出外壳（100%）', () => {
    expect(LINES.length).toBeGreaterThan(50)
    const failed = EVENTS.filter((row) => row.envelope === null)
    expect(failed.map((row) => row.line)).toEqual([])
  })

  it('时间戳是连字符形态 YYYY-MM-DD HH:MM:SS', () => {
    for (const { envelope } of EVENTS) {
      expect(envelope?.timestamp).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
      expect(envelope?.at).toBe(envelope?.timestamp)
    }
  })

  it('级别只有 I / E（本次样本），且都在 EWIDT 内', () => {
    const levels = new Set(EVENTS.map((row) => row.envelope?.level))
    for (const level of levels) {
      expect(['E', 'W', 'I', 'D', 'T']).toContain(level)
    }
    expect(levels.has('I')).toBe(true)
    expect(levels.has('E')).toBe(true)
  })
})

describe('真实日志 fixture：chat/server', () => {
  it("*** 'NAME' entered and joined the game → join", () => {
    const joins = eventsOf('chat/server').filter((event) => event.kind === 'join')
    expect(joins.length).toBeGreaterThan(0)
    for (const join of joins) {
      expect(join.kind === 'join' && join.name).toBe('NAME')
    }
  })

  it('离服两种形态都命中 leave：无括号 / 带括号原因', () => {
    const src = LINES.filter((line) => line.includes('chat/server') && line.includes('has left the game'))
    // 先确认 fixture 真的覆盖了两种形态，否则这条断言会"假绿"。
    const bare = src.filter((line) => /has left the game\s*$/.test(line))
    const withReason = src.filter((line) => line.includes('(Timeout Protection used)'))
    expect(bare.length).toBeGreaterThan(0)
    expect(withReason.length).toBeGreaterThan(0)

    for (const line of src) {
      expect(parseLine(line, V22_RULESET), line).toMatchObject({ kind: 'leave', name: 'NAME' })
    }
    // 无括号形态
    expect(parseLine(bare[0], V22_RULESET)).toMatchObject({
      kind: 'leave',
      name: 'NAME',
      clan: '',
      at: '2026-12-08 20:37:58'
    })
    // 带括号原因形态
    expect(parseLine(withReason[0], V22_RULESET)).toMatchObject({
      kind: 'leave',
      name: 'NAME',
      clan: '',
      at: '2026-12-08 20:40:12'
    })
  })

  it('*** 系统通知落 chat(server) 且整段保留，不按 Name: text 切', () => {
    const notices = [
      '*** DDraceNetwork Mod. Version: 0.6, 20.3',
      '*** please visit DDNet.org or say /info and make sure to read our /rules',
      '*** Welcome to DDraceNetwork!',
      '*** You are now in a solo part',
      '*** You are now out of the solo part',
      '*** You have a jetpack gun',
      '*** You lost your jetpack gun',
      "*** 'NAME' would have timed out, but can use timeout protection now"
    ]
    const stamp = '2026-12-08 20:37:54 I chat/server: '
    for (const notice of notices) {
      const event = parseLine(stamp + notice, V22_RULESET)
      expect(event).toMatchObject({
        kind: 'chat',
        channel: 'server',
        name: '',
        // `*** ` 被剥掉，正文原样保留（含自己的冒号）
        text: notice.slice(4)
      })
    }
  })

  it('chat/server 的每一行都产出 join/leave 或 chat(server)，没有 unknown', () => {
    for (const { event, line } of EVENTS.filter((row) => row.envelope?.system === 'chat/server')) {
      expect(['join', 'leave', 'spectator', 'finish', 'chat'], line).toContain(event.kind)
      if (event.kind === 'chat') {
        expect(event.channel).toBe('server')
      }
    }
  })
})

describe('真实日志 fixture：chat/all', () => {
  it('全部解析成 chat(channel=all)，名字与正文非空', () => {
    const chats = eventsOf('chat/all')
    expect(chats.length).toBeGreaterThan(10)
    for (const chat of chats) {
      expect(chat.kind).toBe('chat')
      expect(chat.kind === 'chat' && chat.channel).toBe('all')
      expect(chat.kind === 'chat' && chat.name.length).toBeGreaterThan(0)
      expect(chat.kind === 'chat' && chat.text.length).toBeGreaterThan(0)
    }
  })

  it('fixture 里正文含冒号的样本只切第一个 ": "', () => {
    // fixture 第 41 行：2026-12-08 20:39:27 I chat/all: NAME: 日富美suki: 恰恰
    const line = LINES.find((row) => row.endsWith('chat/all: NAME: 日富美suki: 恰恰'))
    expect(line).toBeDefined()
    expect(parseLine(String(line), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'all',
      name: 'NAME',
      text: '日富美suki: 恰恰'
    })
  })

  it('正文以冒号结尾时只切第一个 ": "，不丢内容', () => {
    // fixture 第 49 行：2026-12-08 20:40:19 I chat/all: NAME: Dorothy丶c:
    const line = LINES.find((row) => row.endsWith('chat/all: NAME: Dorothy丶c:'))
    expect(line).toBeDefined()
    expect(parseLine(String(line), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'all',
      name: 'NAME',
      text: 'Dorothy丶c:'
    })
  })

  it('真实中文名同样只切第一个 ": "（不脱敏的形态）', () => {
    expect(parseLine('2026-12-08 20:39:27 I chat/all: 最高城: 日富美suki: 恰恰', V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'all',
      name: '最高城',
      text: '日富美suki: 恰恰'
    })
  })

  it('正文以冒号结尾时不丢内容', () => {
    const line = '2026-12-08 20:40:19 I chat/all: MoShui: Dorothy丶c:'
    expect(parseLine(line, V22_RULESET)).toMatchObject({
      kind: 'chat',
      name: 'MoShui',
      text: 'Dorothy丶c:'
    })
  })
})

describe('真实日志 fixture：噪音 system 不被误判成事件', () => {
  it('binds / http / datafile / motd 等一律 unknown（不产 join/chat）', () => {
    const noisy = ['binds', 'http', 'datafile', 'demo_recorder', 'ghost_recorder', 'serverbrowser_http', 'storage', 'gfx', 'engine', 'chatresp', 'motd']
    for (const system of noisy) {
      for (const { event, line } of EVENTS.filter((row) => row.envelope?.system === system)) {
        expect(['join', 'leave', 'spectator', 'finish', 'chat', 'self-join', 'map-change'], line).not.toContain(
          event.kind
        )
      }
    }
  })

  it('client 频道的连接/断开信息不产事件', () => {
    for (const { event, line } of EVENTS.filter((row) => row.envelope?.system === 'client')) {
      expect(event.kind, line).toBe('unknown')
    }
  })
})
describe('真实日志 fixture：chat/whisper 方向箭头', () => {
  /** fixture 里 5 种 whisper 形态：→/← × 单空格/双空格 + 一个中文正文。 */
  const whispers = () => EVENTS.filter((row) => row.envelope?.system === 'chat/whisper')

  it('fixture 覆盖 →/← 与单双空格共 5 条', () => {
    expect(whispers()).toHaveLength(5)
    const contents = whispers().map((row) => row.envelope?.content ?? '')
    expect(contents.filter((c) => c.startsWith('→'))).toHaveLength(3)
    expect(contents.filter((c) => c.startsWith('←'))).toHaveLength(2)
    expect(contents.some((c) => c.includes(':  1'))).toBe(true)
  })

  it('箭头不进名字：name 只有对方昵称，且不误落 chat/all', () => {
    for (const { event, line } of whispers()) {
      expect(event.kind, line).toBe('chat')
      if (event.kind !== 'chat') continue
      expect(event.channel).toBe('whisper')
      expect(event.name).toBe('NAME')
      expect(event.name).not.toContain('→')
      expect(event.name).not.toContain('←')
    }
  })

  it('→ 是 outgoing（我发给对方），← 是 incoming（对方发我）', () => {
    for (const { event, envelope } of whispers()) {
      if (event.kind !== 'chat') continue
      const expected = (envelope?.content ?? '').startsWith('→') ? 'out' : 'in'
      expect(event.direction).toBe(expected)
    }
  })

  it('双空格的正文被 trim（→ NAME:  1 → text="1"）', () => {
    const doubleSpace = LINES.find((row) => row.includes('chat/whisper: → NAME:  1'))
    expect(doubleSpace).toBeDefined()
    expect(parseLine(String(doubleSpace), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'whisper',
      direction: 'out',
      name: 'NAME',
      text: '1'
    })
  })

  it('中文正文的私聊也能解析（→ NAME: 喵）', () => {
    const line = LINES.find((row) => row.endsWith('chat/whisper: → NAME: 喵'))
    expect(line).toBeDefined()
    expect(parseLine(String(line), V22_RULESET)).toMatchObject({
      kind: 'chat',
      channel: 'whisper',
      direction: 'out',
      name: 'NAME',
      text: '喵'
    })
  })
})

describe('真实日志 fixture：chat/team', () => {
  it('队伍聊天按 first ": " 切分，且没有 direction 字段', () => {
    const teams = EVENTS.filter((row) => row.envelope?.system === 'chat/team')
    expect(teams.length).toBeGreaterThan(0)
    for (const { event, line } of teams) {
      expect(event.kind, line).toBe('chat')
      if (event.kind !== 'chat') continue
      expect(event.channel).toBe('team')
      expect(event.name).toBe('NAME')
      expect(event.direction).toBeUndefined()
    }
  })
})
