#!/usr/bin/env node
/**
 * E1 重算成本基准（M0 实验）
 *
 * 目标：量化「每 5s 全量拉取 + 全量重算」的真实代价，作为 M2 改造的对比基线。
 *
 * 用法：
 *   node scripts/bench-presence.mjs                 # 默认 10 次采样，间隔 5s
 *   node scripts/bench-presence.mjs --runs 20 --interval 5000
 *   node scripts/bench-presence.mjs --minutes 60    # 跑 1 小时
 *
 * 输出：控制台表格 + JSON 存档到 docs/architecture/baseline/e1-presence-<ts>.json
 *
 * 说明：本脚本**不启动 Electron**，直接用 Node 复刻画「拉取 + 解析 + 映射 + 排序」
 * 这三段与主进程 PresenceService 等价的热路径，因此不会污染用户数据，也不会
 * 触发单实例锁。它测量的是**算法与数据的成本**，不是 Electron IPC 的开销。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

const MASTER_URL = 'https://master1.ddnet.org/ddnet/15/servers.json'

function parseArgs(argv) {
  const out = { runs: 10, interval: 5000, runsPerSample: 1 }
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i]
    if (key === '--runs') out.runs = Number(argv[++i]) || 10
    else if (key === '--interval') out.interval = Number(argv[++i]) || 5000
    else if (key === '--minutes') {
      const minutes = Number(argv[++i]) || 1
      out.runs = Math.max(1, Math.round((minutes * 60_000) / out.interval))
    }
  }
  return out
}

/** 与 DdnetApi.mapServerClient 等价的字段抽取（保持同样的容错语义）。 */
function toNumber(v) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function mapServerClient(raw) {
  return {
    name: String(raw?.name ?? ''),
    clan: String(raw?.clan ?? ''),
    country: toNumber(raw?.country),
    score: toNumber(raw?.score),
    isPlayer: Boolean(raw?.is_player),
    afk: Boolean(raw?.afk),
    team: toNumber(raw?.team)
  }
}

/** 与 DdnetApi.mapServer 等价：重建整个服务器对象（含 clients 数组）。 */
function mapServer(raw) {
  const outer = raw ?? {}
  // 注意：master 把服务器详情放在 info 下；clients 是 info.clients，不是顶层 clients。
  const info = outer.info ?? outer
  const clients = Array.isArray(info.clients) ? info.clients.map(mapServerClient) : []
  return {
    address: String(outer.addresses?.[0] ?? info.address ?? '').replace(/^tw-[0-9.]+\+udp:\/\//, ''),
    name: String(info.name ?? ''),
    location: String(info.location ?? ''),
    gameType: String(info.game_type ?? ''),
    map: String(info.map ?? ''),
    maxPlayers: toNumber(info.max_players),
    maxClients: toNumber(info.max_clients),
    playerCount: clients.filter((c) => c.isPlayer).length,
    clients
  }
}

/** 与 DdnetApi.sortServers 默认分支等价。 */
function sortByPlayers(list) {
  return [...list].sort((a, b) => b.playerCount - a.playerCount || a.name.localeCompare(b.name))
}

/** 一次完整的「热路径」：拉取 → JSON.parse → map → sort。 */
async function runOnce() {
  const t0 = performance.now()
  const res = await fetch(MASTER_URL, {
    headers: { 'user-agent': 'DDNetX-Bench/1.0', accept: 'application/json' }
  })
  const tHeaders = performance.now()
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  const tBody = performance.now()
  const bytes = Buffer.byteLength(text, 'utf8')
  const parsed = JSON.parse(text)
  const tParse = performance.now()
  const rawServers = Array.isArray(parsed?.servers) ? parsed.servers : []
  const servers = rawServers.map(mapServer)
  const tMap = performance.now()
  const sorted = sortByPlayers(servers)
  const tSort = performance.now()

  const clientCount = servers.reduce((n, s) => n + s.clients.length, 0)
  return {
    fetchMs: tHeaders - t0,
    bodyMs: tBody - tHeaders,
    parseMs: tParse - tBody,
    mapMs: tMap - tParse,
    sortMs: tSort - tMap,
    totalMs: tSort - t0,
    bytes,
    serverCount: servers.length,
    clientCount,
    _sorted: sorted.length
  }
}

function percentile(values, p) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function fmt(n) {
  return Math.round(n * 100) / 100
}

async function main() {
  const args = parseArgs(process.argv)
  console.log(`[E1] 采样 ${args.runs} 次，间隔 ${args.interval}ms，URL=${MASTER_URL}`)

  const samples = []
  const errors = []
  for (let i = 0; i < args.runs; i += 1) {
    try {
      const s = await runOnce()
      samples.push(s)
      process.stdout.write(
        `  #${String(i + 1).padStart(3)} total=${fmt(s.totalMs)}ms fetch=${fmt(s.fetchMs)} parse=${fmt(s.parseMs)} map=${fmt(s.mapMs)} sort=${fmt(s.sortMs)} bytes=${(s.bytes / 1024).toFixed(0)}KB servers=${s.serverCount} clients=${s.clientCount}\n`
      )
    } catch (e) {
      errors.push(String(e?.message ?? e))
      process.stdout.write(`  #${i + 1} FAILED: ${e?.message ?? e}\n`)
    }
    if (i < args.runs - 1) await new Promise((r) => setTimeout(r, args.interval))
  }

  const pick = (k) => samples.map((s) => s[k])
  const summary = {
    runs: args.runs,
    ok: samples.length,
    failed: errors.length,
    intervalMs: args.interval,
    bytes: samples.length ? samples[samples.length - 1].bytes : 0,
    serverCount: samples.length ? samples[samples.length - 1].serverCount : 0,
    clientCount: samples.length ? samples[samples.length - 1].clientCount : 0,
    totalMs: {
      p50: fmt(percentile(pick('totalMs'), 50)),
      p95: fmt(percentile(pick('totalMs'), 95)),
      max: fmt(Math.max(...pick('totalMs').concat(0)))
    },
    fetchMs: { p50: fmt(percentile(pick('fetchMs'), 50)), p95: fmt(percentile(pick('fetchMs'), 95)) },
    parseMs: { p50: fmt(percentile(pick('parseMs'), 50)), p95: fmt(percentile(pick('parseMs'), 95)) },
    mapMs: { p50: fmt(percentile(pick('mapMs'), 50)), p95: fmt(percentile(pick('mapMs'), 95)) },
    sortMs: { p50: fmt(percentile(pick('sortMs'), 50)), p95: fmt(percentile(pick('sortMs'), 95)) },
    hourlyTrafficMB: fmt((samples[0]?.bytes ?? 0) * (3_600_000 / args.interval) / 1024 / 1024),
    errors
  }

  console.log('\n[E1] 汇总')
  console.table({ ...summary, errors: summary.errors.length })
  console.log(
    `\n[E1] 推算：按 ${args.interval}ms 间隔，每小时拉取 ≈ ${summary.hourlyTrafficMB} MB，全量重算 ${args.runs} 次累计 ≈ ${fmt(pick('totalMs').reduce((a, b) => a + b, 0))}ms`
  )

  // 输出到 .bench/（已被 .gitignore 忽略）：这是本地实验结果，
  // 不应该污染仓库。需要长期留存的结论请手写进文档。
  const outDir = path.resolve('.bench')
  mkdirSync(outDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outFile = path.join(outDir, `e1-presence-${stamp}.json`)
  writeFileSync(outFile, JSON.stringify({ summary, samples }, null, 2), 'utf8')
  console.log(`[E1] 基线已存档：${outFile}`)
}

main().catch((e) => {
  console.error('[E1] 失败：', e)
  process.exitCode = 1
})
