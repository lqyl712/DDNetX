import { buildPlayerMap } from './PlayerIndexParser'

/**
 * 生成玩家索引导入 worker 的字符串源码。
 *
 * worker 以 `eval: true` 的模块方式运行，无法直接 import 主进程模块，
 * 因此这里通过 `buildPlayerMap.toString()` 注入与主进程完全相同的实现，
 * 避免解析逻辑出现两份拷贝。
 */
export function buildPlayerIndexWorkerSource(): string {
  return String.raw`
import { readFile } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { Unpackr } from 'msgpackr'

const buildPlayerMap = ${buildPlayerMap.toString()}

parentPort.on('message', async (request) => {
  const db = new DatabaseSync(request.databasePath, {
    enableForeignKeyConstraints: true,
    timeout: 5000
  })

  try {
    parentPort.postMessage({ type: 'progress', state: 'running', current: 0, message: '读取 players.msgpack' })
    const buffer = await readFile(request.filePath)
    parentPort.postMessage({
      type: 'progress',
      state: 'running',
      current: 0,
      total: buffer.length,
      message: '解析 players.msgpack'
    })

    const decoded = new Unpackr({
      useRecords: false,
      int64AsType: 'number',
      mapsAsObjects: true
    }).unpack(buffer)

    if (!Array.isArray(decoded)) {
      throw new Error('players.msgpack 顶层结构不是数组')
    }

    const players = buildPlayerMap(decoded)
    db.exec('DELETE FROM player_index_staging')
    db.exec('BEGIN IMMEDIATE')

    try {
      const insert = db.prepare(
        'INSERT INTO player_index_staging(' +
        'name_key, name, points, rank, team_points, team_rank, ' +
        'personal_points, personal_rank, updated_at' +
        ') VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )

      let current = 0
      for (const player of players.values()) {
        insert.run(
          player.name.toLocaleLowerCase(),
          player.name,
          player.points,
          player.rank,
          player.teamPoints,
          player.teamRank,
          player.personalPoints,
          player.personalRank,
          request.updatedAt
        )
        current += 1
        if (current % 2000 === 0) {
          parentPort.postMessage({
            type: 'progress',
            state: 'running',
            current,
            total: players.size,
            message: '写入玩家索引'
          })
        }
      }

      db.exec('COMMIT')
      parentPort.postMessage({ type: 'done', count: players.size, updatedAt: request.updatedAt })
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    })
  } finally {
    db.close()
  }
})
`
}
