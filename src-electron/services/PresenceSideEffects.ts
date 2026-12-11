/**
 * Presence 副作用：历史事件、系统通知、会话表写入。
 *
 * 从 Presence.ts 抽出的职责（原 :849-957 的 recordTransition / openSession /
 * closeSession / lastKnownServerName / refreshOpenSessions）。
 *
 * 为什么单独一层：
 *   1. 这是**唯一**会写 DB 与推通知的地方，拆出来后「状态机算出了什么」与
 *      「算出来之后对世界做了什么」在代码上是两件事，前者可纯函数单测；
 *   2. unknown 不产生任何副作用的规则集中在一处，不会被后续改动悄悄破坏
 *      （unknown 若写历史，数据源覆盖不足时就会产生假离线事件）。
 */
import type { PresenceMatch } from '@shared/contracts'
import { Logger } from '../utils/logger'
import type { AppDatabase } from './Database'
import type { HistoryService } from './History'
import type { NotificationService } from './Notifications'
import type { PresenceTransition } from './presence-core'

export class PresenceSideEffects {
  private readonly logger = new Logger('PresenceSideEffects')
  /** 已打开会话的 playerId 集合；启动时从 DB 重建，避免重启后重复插入。 */
  private openSessionPlayerIds = new Set<number>()

  constructor(
    private readonly database: AppDatabase,
    private readonly history: HistoryService,
    private readonly notifications: NotificationService
  ) {}

  /**
   * 落一条转移的全部副作用。
   *
   * unknown 不落任何副作用：既不是上线也不是离线，只是「这一轮没看清」。
   * 会话保持打开、历史不记、不推通知，避免数据源覆盖不足时产生假离线事件。
   */
  record(transition: PresenceTransition): void {
    if (transition.type === 'unknown') {
      return
    }
    const serverAddress = transition.match?.serverAddress ?? ''
    const serverName = transition.match?.serverName ?? ''
    const map = transition.match?.map ?? ''

    if (transition.type === 'online') {
      this.openSession(transition.playerId, serverAddress, serverName, map, transition.match?.gameType ?? '')
      this.history.record({
        playerId: transition.playerId,
        playerName: transition.name,
        type: 'online',
        serverAddress,
        serverName,
        map
      })
      this.notifications.create({
        type: 'presence-online',
        eventKey: `online:${transition.playerId}:${serverAddress}:${transition.changedAt}`,
        title: `${transition.name} 已上线`,
        body: `${transition.name} 正在 ${serverName || serverAddress} 游戏`,
        payload: { playerId: transition.playerId, serverAddress }
      })
      return
    }

    if (transition.type === 'offline') {
      this.closeSession(transition.playerId)
      this.history.record({
        playerId: transition.playerId,
        playerName: transition.name,
        type: 'offline',
        serverAddress,
        serverName: serverName || this.lastKnownServerName(transition.playerId),
        map
      })
      this.notifications.create({
        type: 'presence-offline',
        eventKey: `offline:${transition.playerId}:${transition.changedAt}`,
        title: `${transition.name} 已离线`,
        body: `${transition.name} 已离开服务器`,
        payload: { playerId: transition.playerId }
      })
      return
    }

    // server-change
    this.closeSession(transition.playerId)
    this.openSession(
      transition.playerId,
      serverAddress,
      serverName,
      map,
      transition.match?.gameType ?? ''
    )
    this.history.record({
      playerId: transition.playerId,
      playerName: transition.name,
      type: 'server-change',
      serverAddress,
      serverName,
      map
    })
    this.notifications.create({
      type: 'server-change',
      eventKey: `server-change:${transition.playerId}:${serverAddress}:${transition.changedAt}`,
      title: `${transition.name} 更换了服务器`,
      body: `现在在 ${serverName || serverAddress}`,
      payload: { playerId: transition.playerId, serverAddress }
    })
  }

  /**
   * 记录一次改名历史。改名不是状态转移（玩家一直在线），
   * 所以它不进 record() 的分支，而是由调用方单独调用。
   */
  recordRename(playerId: number, from: string, to: string, match: PresenceMatch): void {
    this.history.record({
      playerId,
      playerName: from,
      type: 'rename',
      serverAddress: match.serverAddress,
      serverName: match.serverName,
      map: match.map,
      payload: { from, to }
    })
  }

  /**
   * 打开会话。观测到在线但会话已打开时是幂等的。
   *
   * 注意：本方法对每个「本轮命中」的观测都会被调用（见 PresenceService.performRefresh），
   * 因此必须靠 openSessionPlayerIds 去重，不能靠状态机。
   */
  openSession(
    playerId: number,
    serverAddress: string,
    serverName: string,
    map: string,
    gameType: string
  ): void {
    if (this.openSessionPlayerIds.has(playerId)) {
      return
    }
    const now = new Date().toISOString()
    try {
      this.database.run(
        `INSERT INTO player_sessions(
           player_id, server_address, server_name, map, game_type, started_at, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        playerId,
        serverAddress,
        serverName,
        map,
        gameType,
        now,
        now
      )
      this.openSessionPlayerIds.add(playerId)
    } catch (error) {
      // 外键约束（玩家刚被删）等场景：记一条日志，不让单条会话写入拖垮整轮刷新。
      this.logger.warn('打开在线会话失败', { playerId, serverAddress }, error)
    }
  }

  closeSession(playerId: number): void {
    const now = new Date().toISOString()
    try {
      this.database.run(
        `UPDATE player_sessions
         SET ended_at = ?, last_seen_at = ?
         WHERE player_id = ? AND ended_at IS NULL`,
        now,
        now,
        playerId
      )
      this.openSessionPlayerIds.delete(playerId)
    } catch (error) {
      this.logger.warn('关闭在线会话失败', { playerId }, error)
    }
  }

  lastKnownServerName(playerId: number): string {
    try {
      const row = this.database.get<{ server_name: string }>(
        `SELECT server_name FROM player_sessions
         WHERE player_id = ? AND server_name <> ''
         ORDER BY started_at DESC, id DESC
         LIMIT 1`,
        playerId
      )
      return row?.server_name ?? ''
    } catch {
      return ''
    }
  }

  /** 从 DB 重建「已打开会话」集合。应用启动时调用一次，之后由本类自行维护。 */
  refreshOpenSessions(): void {
    try {
      const rows = this.database.all<{ player_id: number }>(
        'SELECT player_id FROM player_sessions WHERE ended_at IS NULL'
      )
      this.openSessionPlayerIds = new Set(rows.map((row) => row.player_id))
    } catch {
      this.openSessionPlayerIds = new Set()
    }
  }

  /** 只读：当前被认为处于打开状态的玩家（诊断/测试用）。 */
  openSessionIds(): number[] {
    return [...this.openSessionPlayerIds]
  }
}
