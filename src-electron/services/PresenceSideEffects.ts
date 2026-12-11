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
   *
   * **每条副作用独立隔离**：openSession / closeSession / history.record /
   * notifications.create 任一失败都只记 warn，绝不冒泡。
   *
   * 为什么必须隔离（真实崩溃路径）：关注玩家 A 在线 → 用户删除 A → watch_players
   * 行删除、player_sessions 级联删除，但 tracker 里仍留着 A 的状态 → 下一轮仍为 A
   * 产出 offline 转移 → history.record 用已删除的 player_id 插 presence_events →
   * 外键约束失败 → 异常从 performRefresh 冒出 → **整轮刷新失败，所有玩家状态冻结**。
   * 单条副作用失败只应影响那一条。
   */
  record(transition: PresenceTransition): void {
    if (transition.type === 'unknown') {
      return
    }
    const serverAddress = transition.match?.serverAddress ?? ''
    const serverName = transition.match?.serverName ?? ''
    const map = transition.match?.map ?? ''

    if (transition.type === 'online') {
      const opened = this.openSession(
        transition.playerId,
        serverAddress,
        serverName,
        map,
        transition.match?.gameType ?? ''
      )
      // 只有「会话真的被新打开」才写 online 历史。
      // 会话已开着说明这条 online 转移与「首次观测」那条路径重复了（见 performRefresh），
      // 再写一次就会在好友动态里出现两条同一次上线的记录。
      if (opened) {
        this.safe('history.record(online)', transition, () =>
          this.history.record({
            playerId: transition.playerId,
            playerName: transition.name,
            type: 'online',
            serverAddress,
            serverName,
            map
          })
        )
      }
      this.safe('notifications.create(presence-online)', transition, () =>
        this.notifications.create({
          type: 'presence-online',
          eventKey: `online:${transition.playerId}:${serverAddress}:${transition.changedAt}`,
          title: `${transition.name} 已上线`,
          body: `${transition.name} 正在 ${serverName || serverAddress} 游戏`,
          payload: { playerId: transition.playerId, serverAddress }
        })
      )
      return
    }

    if (transition.type === 'offline') {
      this.closeSession(transition.playerId)
      this.safe('history.record(offline)', transition, () =>
        this.history.record({
          playerId: transition.playerId,
          playerName: transition.name,
          type: 'offline',
          serverAddress,
          serverName: serverName || this.lastKnownServerName(transition.playerId),
          map
        })
      )
      this.safe('notifications.create(presence-offline)', transition, () =>
        this.notifications.create({
          type: 'presence-offline',
          eventKey: `offline:${transition.playerId}:${transition.changedAt}`,
          title: `${transition.name} 已离线`,
          body: `${transition.name} 已离开服务器`,
          payload: { playerId: transition.playerId }
        })
      )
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
    this.safe('history.record(server-change)', transition, () =>
      this.history.record({
        playerId: transition.playerId,
        playerName: transition.name,
        type: 'server-change',
        serverAddress,
        serverName,
        map
      })
    )
    this.safe('notifications.create(server-change)', transition, () =>
      this.notifications.create({
        type: 'server-change',
        eventKey: `server-change:${transition.playerId}:${serverAddress}:${transition.changedAt}`,
        title: `${transition.name} 更换了服务器`,
        body: `现在在 ${serverName || serverAddress}`,
        payload: { playerId: transition.playerId, serverAddress }
      })
    )
  }

  /**
   * 执行一条副作用，失败只记日志。
   *
   * 用回调包一层而不是逐个 try/catch：调用点太多，逐个写一定会漏；
   * 而且漏掉的那个恰好就是「外键约束失败」这种真实会抛的路径。
   */
  private safe(action: string, transition: PresenceTransition, run: () => void): void {
    try {
      run()
    } catch (error) {
      this.logger.warn('presence 副作用失败（已隔离，不影响本轮其它转移）', {
        action,
        playerId: transition.playerId,
        type: transition.type
      }, error)
    }
  }

  /**
   * 记录一次改名历史。改名不是状态转移（玩家一直在线），
   * 所以它不进 record() 的分支，而是由调用方单独调用。
   */
  recordRename(playerId: number, from: string, to: string, match: PresenceMatch): void {
    // 与 record() 同一条纪律：改名历史写失败不能连累整轮刷新。
    try {
      this.history.record({
        playerId,
        playerName: from,
        type: 'rename',
        serverAddress: match.serverAddress,
        serverName: match.serverName,
        map: match.map,
        payload: { from, to }
      })
    } catch (error) {
      this.logger.warn('presence 改名历史写入失败（已隔离）', { playerId, from, to }, error)
    }
  }

  /**
   * 打开会话。观测到在线但会话已打开时是幂等的。
   *
   * 注意：本方法对每个「本轮命中」的观测都会被调用（见 PresenceService.performRefresh），
   * 因此必须靠 openSessionPlayerIds 去重，不能靠状态机。
   *
   * @returns **是否新打开了会话**（true = 本次真的插入了一行）。
   *
   * 返回值的用途是决定「要不要写一条 online 历史」：
   *   - 会话刚被打开 → 这是本次在线周期的起点，写一条 online（含地图名）；
   *   - 会话早就开着 → 玩家一直在线，**不写**（否则每轮刷新都会刷屏）。
   *
   * 为什么历史要挂在这里而不是只挂状态转移：玩家首次被观测到时，
   * PresenceTracker 只建立基线、不产生转移；而 openSessionPlayerIds 启动时
   * 由 refreshOpenSessions() 从 player_sessions 重建，所以「已经在线的玩家」
   * 永远不会再产生 online 转移 → 好友连续在线几小时，动态里一条记录都没有。
   * 「会话被新打开」是唯一既不会漏、也不会重复的触发点。
   */
  openSession(
    playerId: number,
    serverAddress: string,
    serverName: string,
    map: string,
    gameType: string
  ): boolean {
    if (this.openSessionPlayerIds.has(playerId)) {
      return false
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
      return true
    } catch (error) {
      // 外键约束（玩家刚被删）等场景：记一条日志，不让单条会话写入拖垮整轮刷新。
      // 插入失败 → 没有「新会话」这件事 → 不写 online 历史（避免写一条无会话支撑的假事件）。
      this.logger.warn('打开在线会话失败', { playerId, serverAddress }, error)
      return false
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

  /**
   * 忘掉单个玩家的会话登记（关注被移除时调用）。
   *
   * 只清内存集合，**不动数据库**：player_sessions 已经由 watch_players 的级联删除
   * 一并清掉了（或即将被清掉），这里再补一条 UPDATE 只会撞上外键约束。
   * 不清的话，该 playerId 会永久留在 openSessionPlayerIds 里，
   * 万一 SQLite 复用了同一个 rowid，新玩家会被误判成「会话已打开」而永远不落库。
   */
  forget(playerId: number): void {
    this.openSessionPlayerIds.delete(playerId)
  }

  /** 只读：当前被认为处于打开状态的玩家（诊断/测试用）。 */
  openSessionIds(): number[] {
    return [...this.openSessionPlayerIds]
  }
}
