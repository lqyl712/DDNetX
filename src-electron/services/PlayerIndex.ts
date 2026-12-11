import { promises as fs } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { PlayerSummary, SyncProgress } from '@shared/contracts'
import { atomicWriteFile } from '../utils/files'
import { Logger } from '../utils/logger'
import { isRecord, nullableNumber, optionalNumber } from '../utils/parse'
import { AppException } from '../utils/result'
import type { AppDatabase } from './Database'
import type { HttpClient } from './HttpClient'
import type { AppPaths } from './Paths'
import { SourceRouter } from './SourceRouter'
import type { SettingsService } from './Settings'
import { buildPlayerIndexWorkerSource } from './PlayerIndexWorker'

interface PlayerIndexRow extends Record<string, unknown> {
  name: string
  points: number
  rank: number | null
  team_points: number
  team_rank: number | null
  personal_points: number
  personal_rank: number | null
}

interface MetaRow extends Record<string, unknown> {
  value: string
  updated_at: string
}

export interface PlayerIndexSearchResult {
  ready: boolean
  player: PlayerSummary | null
  top10: PlayerSummary[]
}

type ProgressListener = (progress: SyncProgress) => void

const IMPORT_WORKER_TIMEOUT_MS = 5 * 60 * 1000

interface IndexDownload {
  source: 'official' | 'mirror'
  etag: string | null
}

export class PlayerIndexService {
  private readonly logger = new Logger('PlayerIndexService')
  private syncing = false
  private progressListener: ProgressListener | null = null
  private readonly router = new SourceRouter()

  constructor(
    private readonly database: AppDatabase,
    private readonly paths: AppPaths,
    private readonly http: HttpClient,
    private readonly settings: SettingsService
  ) {}

  setProgressListener(listener: ProgressListener | null): void {
    this.progressListener = listener
  }

  status(): { enabled: boolean; ready: boolean; updatedAt: string | null } {
    const readyRow = this.database.get<MetaRow>(
      "SELECT value, updated_at FROM player_index_meta WHERE key = 'ready'"
    )
    return {
      enabled: this.settings.get().fullPlayerIndexEnabled,
      ready: readyRow?.value === '1',
      updatedAt: readyRow?.updated_at ?? null
    }
  }

  async search(query: string): Promise<PlayerIndexSearchResult> {
    const status = this.status()
    if (!status.enabled || !status.ready) {
      return { ready: false, player: null, top10: [] }
    }

    const normalized = query.trim().toLocaleLowerCase()
    const rows = this.database.all<PlayerIndexRow>(
      `SELECT *
       FROM player_index
       WHERE name_key = ? OR name_key LIKE ? ESCAPE '\\'
       ORDER BY CASE WHEN name_key = ? THEN 0 ELSE 1 END, points DESC
       LIMIT 10`,
      normalized,
      `${escapeLike(normalized)}%`,
      normalized
    )

    const summaries = rows.map(mapIndexRow)
    return {
      ready: true,
      player: summaries.find((entry) => entry.name.toLocaleLowerCase() === normalized) ?? null,
      top10: summaries
    }
  }

  /** 索引就绪时同步判断某名字是否存在于官方玩家索引（用于改名判定佐证）。 */
  hasName(name: string): boolean {
    const status = this.status()
    if (!status.enabled || !status.ready) {
      return false
    }
    const normalized = name.trim().toLocaleLowerCase()
    if (!normalized) {
      return false
    }
    const row = this.database.get<{ name_key: string }>(
      'SELECT name_key FROM player_index WHERE name_key = ? LIMIT 1',
      normalized
    )
    return Boolean(row)
  }

  async sync(): Promise<void> {
    if (!this.settings.get().fullPlayerIndexEnabled) {
      throw new AppException('PLAYER_INDEX_DISABLED', '完整玩家索引尚未启用')
    }
    if (this.syncing) {
      throw new AppException('PLAYER_INDEX_BUSY', '玩家索引正在导入')
    }

    this.syncing = true
    this.emit('running', '准备玩家索引')
    const filePath = this.paths.getIndexFilePath()
    const tagPath = this.paths.getIndexTagPath()
    let download: IndexDownload | null = null

    try {
      download = await this.downloadIndex(filePath, tagPath)
      if (!download) {
        this.emit('success', '玩家索引已是最新', undefined, undefined)
        return
      }
      const activeDownload = download

      await this.runImportWorker(filePath)
      const updatedAt = new Date().toISOString()

      this.database.transaction(() => {
        this.database.run('DELETE FROM player_index')
        this.database.run(
          `INSERT INTO player_index(
             name_key, name, points, rank, team_points, team_rank,
             personal_points, personal_rank, updated_at
           )
           SELECT name_key, name, points, rank, team_points, team_rank,
                  personal_points, personal_rank, updated_at
           FROM player_index_staging`
        )
        this.setMeta('ready', '1', updatedAt)
        this.setMeta('source', activeDownload.source, updatedAt)
      })

      await atomicWriteFile(tagPath, activeDownload.etag ?? '')
      this.emit('success', '玩家索引导入完成', undefined, undefined)
    } catch (error) {
      if (download) {
        await fs.rm(filePath, { force: true }).catch(() => undefined)
      }
      this.emit('error', error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      this.syncing = false
    }
  }

  async clear(): Promise<void> {
    this.database.transaction(() => {
      this.database.run('DELETE FROM player_index')
      this.database.run('DELETE FROM player_index_staging')
      this.database.run("DELETE FROM player_index_meta WHERE key IN ('ready', 'source')")
    })
    await fs.rm(this.paths.getIndexFilePath(), { force: true }).catch(() => undefined)
    await fs.rm(this.paths.getIndexTagPath(), { force: true }).catch(() => undefined)
  }

  private async downloadIndex(filePath: string, tagPath: string): Promise<IndexDownload | null> {
    this.router.setMode(this.settings.get().dataSourceMode)
    const attempts = this.router.attempts('player-index')
    if (!attempts.length) {
      throw new AppException('PLAYER_INDEX_OFFLINE', '离线模式不能同步玩家索引', true)
    }

    const previousTag = await fs.readFile(tagPath, 'utf8').catch(() => null)

    for (const attempt of attempts) {
      const metadata = await this.http.head(attempt.url)
      if (metadata.ok && metadata.etag && previousTag && metadata.etag === previousTag) {
        return null
      }

      try {
        const result = await this.http.download(attempt.url, filePath, (current, total) => {
          this.emit(
            'running',
            '下载 players.msgpack',
            current,
            total ?? undefined
          )
        })
        return {
          source: attempt.source,
          etag: result.etag
        }
      } catch {
        this.emit('running', '下载失败，尝试备用来源')
      }
    }

    throw new AppException('PLAYER_INDEX_DOWNLOAD_FAILED', '玩家索引下载失败', true)
  }

  private runImportWorker(filePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false
      const worker = new Worker(buildPlayerIndexWorkerSource(), {
        eval: true,
        type: 'module',
        stdout: true,
        stderr: true
      } as never)

      const timer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        void worker.terminate().catch(() => undefined)
        reject(new AppException('PLAYER_INDEX_IMPORT_TIMEOUT', '玩家索引导入超时', true))
      }, IMPORT_WORKER_TIMEOUT_MS)

      const settle = (finish: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        finish()
      }

      worker.stderr?.on('data', (chunk: Buffer) => {
        this.logger.error(String(chunk).trim())
      })

      worker.on('message', (message: unknown) => {
        if (!isRecord(message)) {
          return
        }
        if (message.type === 'progress') {
          this.emit(
            'running',
            String(message.message ?? '导入玩家索引'),
            optionalNumber(message.current),
            optionalNumber(message.total)
          )
        } else if (message.type === 'done') {
          settle(() => {
            void worker.terminate().then(
              () => resolve(),
              () => resolve()
            )
          })
        } else if (message.type === 'error') {
          const failure = new Error(String(message.message))
          settle(() => {
            void worker.terminate().then(
              () => reject(failure),
              () => reject(failure)
            )
          })
        }
      })
      worker.on('error', (error) => {
        this.logger.error('玩家索引 worker 错误', error)
        settle(() => {
          void worker.terminate().catch(() => undefined)
          reject(error)
        })
      })
      worker.on('exit', (code) => {
        settle(() => {
          const reason =
            code === 0
              ? '玩家索引 worker 未发送完成信号即退出'
              : `玩家索引 worker 异常退出：${code}`
          reject(new AppException('PLAYER_INDEX_IMPORT_FAILED', reason))
        })
      })
      worker.postMessage({
        filePath,
        databasePath: this.database.filePath,
        updatedAt: new Date().toISOString()
      })
    })
  }

  private setMeta(key: string, value: string, updatedAt: string): void {
    this.database.run(
      `INSERT INTO player_index_meta(key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      value,
      updatedAt
    )
  }

  private emit(
    state: SyncProgress['state'],
    message: string,
    current?: number,
    total?: number
  ): void {
    this.progressListener?.({
      task: 'player-index',
      state,
      message,
      current,
      total,
      updatedAt: new Date().toISOString()
    })
  }
}

function mapIndexRow(row: PlayerIndexRow): PlayerSummary {
  return {
    name: String(row.name),
    points: Number(row.points),
    rank: nullableNumber(row.rank),
    teamPoints: Number(row.team_points),
    teamRank: nullableNumber(row.team_rank),
    personalPoints: Number(row.personal_points),
    personalRank: nullableNumber(row.personal_rank)
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}
