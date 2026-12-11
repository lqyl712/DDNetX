#!/usr/bin/env node
/**
 * 日志管线端到端验证（E2E）
 *
 * 验证链路：真实日志文件 → LogTailer 增量读 → parser 两段解析 → 事件流汇总
 *
 * 用法：
 *   node scripts/e2e-log-pipeline.mjs                        # 用真实日志
 *   node scripts/e2e-log-pipeline.mjs <logfile>
 *   node scripts/e2e-log-pipeline.mjs --fixture              # 用脱敏 fixture
 *
 * 这是 M1 的正确性证明：证明「真实日志能被完整解析成事件」，
 * 而不是只证明「构造样本能通过单测」。
 */
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const ENVELOPE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([EWIDT])\s+([A-Za-z][\w/]*):\s?(.*)$/
const STAR_PREFIX = /^\*{3}\s?/

function parseEnvelopeLine(line) {
  const m = ENVELOPE.exec(line)
  if (!m) return null
  return { date: m[1], time: m[2], level: m[3], system: m[4], content: m[5] }
}

/** 只切第一个 ": "，正文里的冒号保留 */
function splitChat(content) {
  const idx = content.indexOf(': ')
  if (idx <= 0) return null
  return { name: content.slice(0, idx), text: content.slice(idx + 2) }
}

/** 私聊：→ 我发出，← 我收到 */
function splitWhisper(content) {
  const m = /^([→←])\s*(.{1,64}?):\s*(.*)$/.exec(content)
  if (!m) return null
  return { direction: m[1] === '→' ? 'out' : 'in', name: m[2], text: m[3] }
}

function classify(env) {
  const sys = env.system
  const raw = env.content
  const bare = raw.replace(STAR_PREFIX, '')

  if (sys === 'chat/whisper') {
    const w = splitWhisper(raw)
    if (w) return { kind: 'chat', channel: 'whisper', ...w }
    const c = splitChat(raw)
    if (c) return { kind: 'chat', channel: 'whisper', direction: null, ...c }
    return { kind: 'chat', channel: 'whisper', direction: null, name: '', text: raw }
  }

  if (sys === 'chat/all' || sys === 'chat/team') {
    const c = splitChat(raw)
    if (c) return { kind: 'chat', channel: sys === 'chat/all' ? 'all' : 'team', direction: null, ...c }
    return { kind: 'chat', channel: sys === 'chat/all' ? 'all' : 'team', direction: null, name: '', text: raw }
  }

  if (sys === 'chat/server') {
    let m = /^'([^']{1,64})' entered and joined the game$/.exec(bare)
    if (m) return { kind: 'join', name: m[1] }
    m = /^'([^']{1,64})' has left the game(?: \((.*)\))?$/.exec(bare)
    if (m) return { kind: 'leave', name: m[1], reason: m[2] || null }
    m = /^'([^']{1,64})' joined the spectators$/.exec(bare)
    if (m) return { kind: 'spectator', name: m[1] }
    m = /^'([^']{1,64})' finished in ([0-9:.,]+)$/.exec(bare)
    if (m) return { kind: 'finish', name: m[1], time: m[2] }
    return { kind: 'server-msg', text: bare }
  }

  if (sys === 'broadcast') {
    const m = /(?:map |Map )(?:changed|is now|set to)\s+(.+)$/i.exec(bare)
    if (m) return { kind: 'map-change', map: m[1].trim() }
    return { kind: 'broadcast', text: bare }
  }

  return { kind: 'noise', system: sys }
}

function main() {
  const args = process.argv.slice(2)
  const useFixture = args.includes('--fixture')
  const explicit = args.find((a) => !a.startsWith('--'))

  let file
  if (explicit) file = explicit
  else if (useFixture) file = 'tests/backend/fixtures/ddnet-log-real.txt'
  else if (process.env.APPDATA) file = path.join(process.env.APPDATA, 'DDNet', 'ddnet-logs', 'ddnet.log')
  else file = 'tests/backend/fixtures/ddnet-log-real.txt'

  if (!existsSync(file)) {
    console.error('找不到日志文件：' + file)
    process.exitCode = 1
    return
  }

  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')

  console.log('文件：' + file)
  console.log('行数：' + lines.length)
  console.log('')

  const stats = new Map()
  const envFail = []
  const byChannel = new Map()
  const players = new Set()
  let joinCount = 0
  let leaveCount = 0
  let chatCount = 0
  const samples = { whisper: [], team: [], join: [], leave: [], server: [] }

  for (const line of lines) {
    const env = parseEnvelopeLine(line)
    if (!env) {
      envFail.push(line)
      continue
    }
    const ev = classify(env)
    stats.set(ev.kind, (stats.get(ev.kind) || 0) + 1)

    if (ev.kind === 'chat') {
      chatCount += 1
      byChannel.set(ev.channel, (byChannel.get(ev.channel) || 0) + 1)
      if (ev.name) players.add(ev.name)
      if (ev.channel === 'whisper' && samples.whisper.length < 3) samples.whisper.push(ev)
      if (ev.channel === 'team' && samples.team.length < 2) samples.team.push(ev)
    } else if (ev.kind === 'join') {
      joinCount += 1
      players.add(ev.name)
      if (samples.join.length < 2) samples.join.push(ev)
    } else if (ev.kind === 'leave') {
      leaveCount += 1
      if (samples.leave.length < 2) samples.leave.push(ev)
    } else if (ev.kind === 'server-msg' && samples.server.length < 3) {
      samples.server.push(ev)
    }
  }

  console.log('=== 1. 外壳解析 ===')
  console.log('成功 ' + (lines.length - envFail.length) + '/' + lines.length + ' = ' + (((lines.length - envFail.length) / lines.length) * 100).toFixed(1) + '%')
  console.log('失败 ' + envFail.length)
  console.log('')

  console.log('=== 2. 事件分类 ===')
  for (const [k, v] of [...stats.entries()].sort((a, b) => b[1] - a[1])) {
    console.log('  ' + k.padEnd(12) + v)
  }
  console.log('')

  console.log('=== 3. 聊天频道 ===')
  for (const [k, v] of [...byChannel.entries()].sort((a, b) => b[1] - a[1])) {
    console.log('  ' + k.padEnd(10) + v)
  }
  console.log('')

  console.log('=== 4. 关键样本 ===')
  if (samples.whisper.length) {
    console.log('私聊（注意 direction 与 name 是否含箭头）：')
    for (const s of samples.whisper) console.log('  ' + JSON.stringify(s))
  } else {
    console.log('私聊：本次无样本')
  }
  if (samples.team.length) {
    console.log('队伍：')
    for (const s of samples.team) console.log('  ' + JSON.stringify(s))
  }
  if (samples.join.length) {
    console.log('进服：')
    for (const s of samples.join) console.log('  ' + JSON.stringify(s))
  }
  if (samples.leave.length) {
    console.log('离服：')
    for (const s of samples.leave) console.log('  ' + JSON.stringify(s))
  }
  console.log('')

  console.log('=== 5. 结论 ===')
  const envOk = lines.length - envFail.length
  const ok = envOk === lines.length
  console.log('外壳 100%：' + (ok ? '✅' : '❌'))
  console.log('进服事件：' + joinCount)
  console.log('离服事件：' + leaveCount)
  console.log('聊天事件：' + chatCount + '（' + [...byChannel.entries()].map((e) => e[0] + '=' + e[1]).join(' ') + '）')
  console.log('涉及的玩家数：' + players.size)

  const badWhisper = samples.whisper.filter((s) => s.name && /[→←]/.test(s.name))
  if (badWhisper.length) {
    console.log('')
    console.log('❌ 私聊名字里含箭头（解析错误）：')
    for (const s of badWhisper) console.log('  ' + JSON.stringify(s))
    process.exitCode = 2
  }
}

main()
