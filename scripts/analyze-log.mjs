#!/usr/bin/env node
/**
 * 真实日志分析器（用于校准解析规则）
 *
 * 用法：
 *   node scripts/analyze-log.mjs <path-to-ddnet.log>
 *   node scripts/analyze-log.mjs "%APPDATA%/DDNet/ddnet-logs/ddnet.log" --show-unknown 30
 *
 * 格式来源：2026-12-08 抓到 288 行真实日志实测确认。
 *   - 日期用连字符 2026-12-08（不是斜杠）
 *   - chat/server 内容带 "*** " 前缀
 *   - 聊天正文可能含冒号（只切第一个 ": "）
 */

import { readFileSync } from 'node:fs'

/** 外壳：日期 时间 级别 system: 内容 */
const ENVELOPE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([EWIDT])\s+([A-Za-z][\w/]*):\s?(.*)$/

/** chat/server 的系统消息前缀 */
const STAR_PREFIX = /^\*{3}\s?/

/** 内容层规则（先剥 *** 前缀再匹配） */
const CONTENT_RULES = [
  { id: 'join-quoted', re: /^'([^']{1,64})' entered and joined the game$/ },
  { id: 'join-plain', re: /^([^:]{1,64}?) entered the game$/ },
  { id: 'leave-quoted', re: /^'([^']{1,64})' has left the game(?: \((.*)\))?$/ },
  { id: 'leave-plain', re: /^([^:]{1,64}?) has left the game(?: \((.*)\))?$/ },
  { id: 'spectator-quoted', re: /^'([^']{1,64})' joined the spectators$/ },
  { id: 'finish-quoted', re: /^'([^']{1,64})' finished in ([0-9:.,]+)$/ },
  { id: 'chat-name-colon', re: /^(.{1,64}?):\s+(.+)$/ }
]

/** 与业务无关的纯噪音 system，统计时单列 */
const NOISE_SYSTEMS = new Set(['binds', 'http', 'serverbrowser_http', 'storage', 'datafile', 'gfx', 'sound', 'sdl', 'png', 'textrender', 'localization', 'joystick', 'ghost_recorder', 'demo_recorder', 'chatresp'])

function parseArgs(argv) {
  const out = { file: null, showUnknown: 20 }
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--show-unknown') out.showUnknown = Number(argv[++i]) || 20
    else if (!out.file) out.file = argv[i]
  }
  return out
}

function classify(content) {
  const bare = content.replace(STAR_PREFIX, '')
  const hit = CONTENT_RULES.find((r) => r.re.test(bare))
  return { bare, ruleId: hit ? hit.id : 'UNKNOWN' }
}

function main() {
  const args = parseArgs(process.argv)
  if (!args.file) {
    console.error('用法：node scripts/analyze-log.mjs <path-to-ddnet.log> [--show-unknown N]')
    process.exitCode = 1
    return
  }

  let text
  try {
    text = readFileSync(args.file, 'utf8')
  } catch (e) {
    console.error('读取失败：' + (e && e.message ? e.message : e))
    process.exitCode = 1
    return
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
  console.log('文件：' + args.file)
  console.log('总行数（非空）：' + lines.length)
  console.log('')

  if (lines.length === 0) {
    console.log('文件为空。可能原因：游戏刚启动还没写入，或 loglevel 过高。')
    return
  }

  const envFail = []
  const bySystem = new Map()
  const levels = new Map()
  let envOk = 0

  for (const line of lines) {
    const m = ENVELOPE.exec(line)
    if (!m) {
      envFail.push(line)
      continue
    }
    envOk += 1
    levels.set(m[3], (levels.get(m[3]) || 0) + 1)
    const sys = m[4]
    if (!bySystem.has(sys)) bySystem.set(sys, [])
    bySystem.get(sys).push({ at: m[1] + ' ' + m[2], content: m[5] })
  }

  console.log('=== 1. 外壳解析 ===')
  console.log('成功：' + envOk + ' / ' + lines.length + '  (' + ((envOk / lines.length) * 100).toFixed(1) + '%)')
  console.log('失败：' + envFail.length)
  console.log('级别分布：' + [...levels.entries()].map((e) => e[0] + '=' + e[1]).join(' '))
  console.log('')

  console.log('=== 2. system 分布与规则命中 ===')
  const systems = [...bySystem.entries()].sort((a, b) => b[1].length - a[1].length)
  let bizUnknown = 0
  const unknownList = []

  for (const entry of systems) {
    const sys = entry[0]
    const items = entry[1]
    const hits = new Map()
    for (const item of items) {
      const c = classify(item.content)
      hits.set(c.ruleId, (hits.get(c.ruleId) || 0) + 1)
      if (c.ruleId === 'UNKNOWN' && !NOISE_SYSTEMS.has(sys)) {
        bizUnknown += 1
        unknownList.push({ sys, content: c.bare })
      }
    }
    const tag = NOISE_SYSTEMS.has(sys) ? ' [噪音]' : ''
    console.log('')
    console.log('[' + sys + '] ' + items.length + ' 行' + tag)
    console.log('  命中：' + [...hits.entries()].map((e) => e[0] + '=' + e[1]).join(' '))
    for (const item of items.slice(0, 2)) {
      console.log('    | ' + item.content.slice(0, 150))
    }
  }
  console.log('')

  console.log('=== 3. 业务相关未匹配内容 ===')
  console.log('数量：' + bizUnknown)
  for (const u of unknownList.slice(0, args.showUnknown)) {
    console.log('  [' + u.sys + '] ' + u.content.slice(0, 180))
  }
  if (unknownList.length > args.showUnknown) {
    console.log('  ... 还有 ' + (unknownList.length - args.showUnknown) + ' 条')
  }
  console.log('')

  if (envFail.length > 0) {
    console.log('=== 4. 外壳解析失败行（前 10 条） ===')
    for (const l of envFail.slice(0, 10)) console.log('  | ' + l.slice(0, 200))
    console.log('')
  }

  console.log('=== 5. 结论 ===')
  if (envOk === 0) {
    console.log('外壳 0% → 格式与预期不符，需重新设计正则。')
  } else if (bizUnknown === 0 && envFail.length === 0) {
    console.log('外壳 100% + 业务内容全部命中 → 规则表可标记为「已校准」。')
  } else {
    console.log('外壳 ' + ((envOk / lines.length) * 100).toFixed(1) + '%，业务未匹配 ' + bizUnknown + ' 条 → 需按上面样本补规则。')
  }
}

main()
