// 线上只读验证脚本：从 DDNet master server 随机取在线玩家，
// 比对 servers.json 的游戏内 score 与官方玩家接口返回的 DDNet 总积分，
// 用于验证「与我同服」分数列应显示 DDNet 积分而非游戏内 score。
//
// 运行：node scripts/verify-live.mjs [采样人数]
// 只读，不写入任何数据。

const SERVERS_URL = 'https://master1.ddnet.org/ddnet/15/servers.json'
const PLAYER_URL = 'https://ddnet.org/players/?json2='

const sampleSize = Number.parseInt(process.argv[2] ?? '5', 10) || 5

function pickRandom(items, count) {
  const pool = [...items]
  const picked = []
  while (pool.length > 0 && picked.length < count) {
    const index = Math.floor(Math.random() * pool.length)
    picked.push(pool.splice(index, 1)[0])
  }
  return picked
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'DDNetX-verify-live' } })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`)
  }
  return response.json()
}

// 在线玩家位于 server.info.clients（servers.json 顶层不含 clients）。
function collectOnlinePlayers(servers) {
  const players = []
  for (const server of servers) {
    const info = server?.info
    const clients = Array.isArray(info?.clients) ? info.clients : []
    for (const client of clients) {
      if (!client || typeof client.name !== 'string' || !client.name.trim()) {
        continue
      }
      if (client.is_player === false) {
        continue
      }
      players.push({
        name: client.name.trim(),
        score: client.score,
        team: client.team,
        serverName: typeof info?.name === 'string' ? info.name : '',
        clientScoreKind: info?.client_score_kind ?? 'unknown'
      })
    }
  }
  return players
}

// 官方返回形如 { player: "<name>", points: { rank, points, total }, ... }
function readPoints(payload) {
  const record =
    payload && typeof payload === 'object' && payload.player && typeof payload.player === 'object'
      ? payload.player
      : payload
  const points = record?.points
  if (!points || typeof points !== 'object') {
    return null
  }
  const value = Number(points.points)
  return {
    points: Number.isFinite(value) ? value : null,
    rank: points.rank ?? null
  }
}

async function main() {
  console.log(`[verify-live] 拉取 ${SERVERS_URL}`)
  const payload = await fetchJson(SERVERS_URL)
  const servers = Array.isArray(payload?.servers) ? payload.servers : []
  const players = collectOnlinePlayers(servers)

  console.log(`[verify-live] 在线服务器 ${servers.length} 个，在线玩家 ${players.length} 名`)
  if (players.length === 0) {
    console.log('[verify-live] 未采集到在线玩家，稍后重试。')
    return
  }

  const samples = pickRandom(players, sampleSize)
  console.log(`[verify-live] 随机抽取 ${samples.length} 名玩家：\n`)

  let differing = 0
  for (const sample of samples) {
    let detail = null
    let failure = ''
    try {
      detail = readPoints(await fetchJson(PLAYER_URL + encodeURIComponent(sample.name)))
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }

    const pointsText = failure
      ? `查询失败：${failure}`
      : detail
        ? `${detail.points}（rank=${detail.rank}）`
        : '无 DDNet 积分档案（该玩家未上榜）'

    if (!failure && detail && detail.points !== sample.score) {
      differing += 1
    }

    console.log(
      [
        `玩家：${sample.name}`,
        `  服务器：${sample.serverName}`,
        `  servers.json.score（游戏内，kind=${sample.clientScoreKind}）：${sample.score}`,
        `  ddnet.org 总积分（统一分数源应显示）：${pointsText}`
      ].join('\n')
    )
    console.log('')
  }

  console.log(
    `[verify-live] 完成：${differing}/${samples.length} 名玩家的 DDNet 积分与游戏内 score 不同，` +
      '证明「与我同服」分数列不应直接使用游戏内 score。'
  )
}

main().catch((error) => {
  console.error('[verify-live] 失败：', error)
  process.exitCode = 1
})
