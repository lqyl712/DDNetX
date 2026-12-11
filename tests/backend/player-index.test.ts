import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pack } from 'msgpackr'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src-electron/services/Database'
import { AppPaths } from '../../src-electron/services/Paths'
import { PlayerIndexService } from '../../src-electron/services/PlayerIndex'
import { buildPlayerMap } from '../../src-electron/services/PlayerIndexParser'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  )
})

describe('players.msgpack 索引解析', () => {
  it('按官方顶层数组顺序计算积分与排名', () => {
    const decoded = [
      [],
      [],
      3,
      [
        ['Alice', 100],
        ['Bob', 50]
      ],
      [],
      [],
      [],
      [['Alice', 30]],
      [['Alice', 10]]
    ]

    const players = buildPlayerMap(decoded)
    expect(players.get('alice')).toMatchObject({
      name: 'Alice',
      points: 100,
      rank: 1,
      teamPoints: 30,
      teamRank: 1,
      personalPoints: 10,
      personalRank: 1
    })
    expect(players.get('bob')).toMatchObject({ points: 50, rank: 2 })
  })

  it('下载成功但导入失败时不写 tag，修正文件后可重试成功', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ddnetx-index-'))
    temporaryDirectories.push(directory)
    const paths = new AppPaths({
      rootDir: directory,
      userDataPath: path.join(directory, 'user-data')
    })
    const database = new AppDatabase(paths.getDatabasePath())
    let downloadCount = 0
    const validIndex = pack([
      [],
      [],
      1,
      [['Alice', 100]],
      [],
      [],
      [],
      [],
      []
    ])
    const http = {
      head: async () => ({ ok: true, etag: '"v1"', status: 200 }),
      download: async (_url: string, destination: string) => {
        const content = downloadCount++ === 0 ? Buffer.from('invalid-msgpack') : validIndex
        await fs.mkdir(path.dirname(destination), { recursive: true })
        await fs.writeFile(destination, content)
        return { etag: '"v1"', bytes: content.length }
      }
    }
    const service = new PlayerIndexService(
      database,
      paths,
      http as never,
      { get: () => ({ fullPlayerIndexEnabled: true, dataSourceMode: 'official' }) } as never
    )

    await expect(service.sync()).rejects.toThrow()
    await expect(fs.readFile(paths.getIndexTagPath(), 'utf8')).rejects.toThrow()

    await service.sync()
    expect(await fs.readFile(paths.getIndexTagPath(), 'utf8')).toBe('"v1"')
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_index')?.count
    ).toBe(1)
    database.close()
  })
})
