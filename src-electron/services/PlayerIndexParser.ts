export interface PlayerIndexRow {
  name: string
  points: number
  rank: number | null
  teamPoints: number
  teamRank: number | null
  personalPoints: number
  personalRank: number | null
}

/**
 * 从官方 players.msgpack 解码结果构建玩家积分表。
 *
 * 注意：该实现会被 PlayerIndexWorker 通过 `Function.prototype.toString`
 * 注入到 worker 字符串源码中复用，因此必须保持**自包含**（仅依赖全局对象，
 * 不引用模块作用域内的其它函数）。
 */
export function buildPlayerMap(decoded: unknown[]): Map<string, PlayerIndexRow> {
  const players = new Map<string, PlayerIndexRow>()
  const rankLists: Array<{
    index: number
    pointsKey: 'points' | 'personalPoints' | 'teamPoints'
    rankKey: 'rank' | 'personalRank' | 'teamRank'
  }> = [
    { index: 3, pointsKey: 'points', rankKey: 'rank' },
    { index: 7, pointsKey: 'teamPoints', rankKey: 'teamRank' },
    { index: 8, pointsKey: 'personalPoints', rankKey: 'personalRank' }
  ]

  for (const target of rankLists) {
    const list = decoded[target.index]
    if (!Array.isArray(list)) {
      continue
    }

    for (let index = 0; index < list.length; index += 1) {
      const entry = list[index]
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
        continue
      }

      const name = entry[0]
      const key = name.toLocaleLowerCase()
      let player = players.get(key)
      if (!player) {
        player = {
          name,
          points: 0,
          rank: null,
          teamPoints: 0,
          teamRank: null,
          personalPoints: 0,
          personalRank: null
        }
      }

      const parsed = Number(entry[1])
      player[target.pointsKey] = Number.isFinite(parsed) ? parsed : 0
      player[target.rankKey] = index + 1
      players.set(key, player)
    }
  }

  return players
}
