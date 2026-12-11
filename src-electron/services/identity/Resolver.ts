/**
 * IdentityResolver：名字 + 战队 → identity。
 *
 * 设计见 docs/architecture/IDENTITY-DESIGN.md。核心约定：
 *   - 名字是可变的属性，player_identity.id 才是不变的主键；
 *   - resolve 命中别名即置信度 1.0；未命中时按 4.2 的权重打分，
 *     >= 0.9 才自动合并，否则新建 identity —— 所有自动合并都能用 split 撤销。
 */
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../Database'
import { nameSimilarity, normalizeClan, normalizeName } from './normalize'

/** 一条别名记录（name_alias 行）。 */
export interface NameAlias {
  identityId: string
  nameNorm: string
  nameRaw: string
  clanNorm: string
  firstSeenAt: string
  lastSeenAt: string
  seenCount: number
}

/** 解析结果。confidence = 1 表示直接命中（或新建），< 1 表示推断。 */
export interface IdentityRef {
  identityId: string
  displayName: string
  clan: string
  confidence: number
  isNew: boolean
}

export interface RenameContext {
  serverKey?: string
  /**
   * 当前观测所在的逻辑时钟。只有给了 version，「曾在同一 session 出现过」这 0.1 分
   * 才有意义：没有时刻就无法判断两条会话是否真的重叠，历史同服不等于同时在线。
   */
  version?: number
  /** 同一服务器上刚刚消失的旧名字（原始写法或已规范化均可）。 */
  vanishedName?: string
}

export interface RenameCandidate {
  fromIdentityId: string
  fromName: string
  toName: string
  confidence: number
  /** 命中的信号，便于 UI 解释：same-clan / vanished / name-similarity / shared-server。 */
  signals: string[]
}

export interface IdentityResolverOptions {
  now?: () => Date
  newId?: () => string
}

export interface IdentitySessionInput {
  serverKey: string
  serverName?: string
  map?: string
  gameType?: string
  /** 逻辑时钟，不是时间戳（见 M0 诊断 H9）。 */
  startedVersion: number
}

export interface IdentitySession {
  id: number
  identityId: string
  serverKey: string
  serverName: string
  map: string
  gameType: string
  startedVersion: number
  endedVersion: number | null
  startedAt: string
  endedAt: string | null
}

/** 信号分值（IDENTITY-DESIGN.md 4.2）。 */
export const IDENTITY_SIGNAL_WEIGHTS = {
  sameClan: 0.4,
  vanished: 0.3,
  nameSimilarity: 0.2,
  sharedServer: 0.1
} as const

/** >= 0.9 自动合并；0.6–0.9 提示确认；< 0.6 视为新玩家。 */
export const AUTO_MERGE_THRESHOLD = 0.9
export const SUGGEST_THRESHOLD = 0.6

/** 名字相似度门槛：> 0.6 才计分。 */
export const NAME_SIMILARITY_THRESHOLD = 0.6

/**
 * 模糊候选池上限。
 *
 * 精确候选（同名或同战队）之外，还要看「名字相近」的历史身份。全表扫描在
 * 别名上万后会拖慢每一次 join 事件，所以只取最近活跃的若干条做模糊池：
 * 改名几乎总发生在活跃玩家身上，冷门别名几乎没有改名推断价值。
 */
const FUZZY_POOL_LIMIT = 200

interface AliasRow extends Record<string, unknown> {
  identity_id: string
  name_norm: string
  name_raw: string
  clan_norm: string
  first_seen_at: string
  last_seen_at: string
  seen_count: number
}

interface IdentityRow extends Record<string, unknown> {
  id: string
  display_name: string
  created_at: string
  merged_into: string | null
}

interface SessionRow extends Record<string, unknown> {
  id: number
  identity_id: string
  server_key: string
  server_name: string
  map: string
  game_type: string
  started_version: number
  ended_version: number | null
  started_at: string
  ended_at: string | null
}

function toAlias(row: AliasRow): NameAlias {
  return {
    identityId: row.identity_id,
    nameNorm: row.name_norm,
    nameRaw: row.name_raw,
    clanNorm: row.clan_norm,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    seenCount: Number(row.seen_count)
  }
}

function toSession(row: SessionRow): IdentitySession {
  return {
    id: Number(row.id),
    identityId: row.identity_id,
    serverKey: row.server_key,
    serverName: row.server_name,
    map: row.map,
    gameType: row.game_type,
    startedVersion: Number(row.started_version),
    endedVersion: row.ended_version === null ? null : Number(row.ended_version),
    startedAt: row.started_at,
    endedAt: row.ended_at
  }
}

export class IdentityResolver {
  private readonly now: () => Date
  private readonly newId: () => string

  constructor(
    private readonly database: AppDatabase,
    options: IdentityResolverOptions = {}
  ) {
    this.now = options.now ?? (() => new Date())
    this.newId = options.newId ?? (() => randomUUID())
  }

  /**
   * 观测到的名字 + 战队 → identity；不存在则创建。
   *
   * context 是可选的：PresenceEngine 知道「同一服务器上刚走的那个名字」时传进来，
   * 改名推断才有「同服务器 + 旧名消失」这 0.3 分，否则永远够不到自动合并阈值。
   */
  resolve(nameRaw: string, clanRaw: string, context: RenameContext = {}): IdentityRef {
    const nameNorm = normalizeName(nameRaw)
    const clanNorm = normalizeClan(clanRaw)
    const displayName = typeof nameRaw === 'string' ? nameRaw.trim() : ''
    const clan = typeof clanRaw === 'string' ? clanRaw.trim() : ''

    // 1) 精确命中 (name_norm, clan_norm)：置信度 1.0。
    const direct = this.findIdentityByAlias(nameNorm, clanNorm)
    if (direct) {
      return this.touchAlias(direct, nameNorm, displayName, clanNorm, clan, 1)
    }

    // 2) 同名、换了战队 —— 验收标准 #4：clan 变化不视为换人。
    //
    // 这条**不能**靠 4.2 的信号表得出：表里没有任何一项覆盖「名字相同但 clan 不同」，
    // 纯打分只能到 0.2，会被判成新玩家。而同名同 clan 都已被认定为暂时无法区分
    // （见验收 #7 的已知局限），那么「同名即同一人」是这套弱标识模型的必然推论。
    const sameName = this.findIdentityByExactName(nameNorm)
    if (sameName) {
      return this.touchAlias(sameName, nameNorm, displayName, clanNorm, clan, 0.9)
    }

    // 3) 改名推断：只有 >= 0.9 才自动合并（0.6–0.9 交给 detectRename 提示用户）。
    const candidate = this.bestRenameCandidate(nameNorm, clanNorm, context)
    if (candidate && candidate.score >= AUTO_MERGE_THRESHOLD) {
      return this.touchAlias(
        candidate.identityId,
        nameNorm,
        displayName,
        clanNorm,
        clan,
        candidate.score
      )
    }

    const identityId = this.createIdentity(displayName, clan)
    return { identityId, displayName, clan, confidence: 1, isNew: true }
  }

  /** 尝试推断「疑似改名」，返回候选（不自动合并）。 */
  detectRename(
    nameRaw: string,
    clanRaw: string,
    context: RenameContext = {}
  ): RenameCandidate | null {
    const nameNorm = normalizeName(nameRaw)
    const clanNorm = normalizeClan(clanRaw)
    // 直接命中已有别名 = 这不是改名，是同一个人。再往下算会把自己算成候选。
    if (this.findIdentityByAlias(nameNorm, clanNorm)) return null

    const best = this.bestRenameCandidate(nameNorm, clanNorm, context)
    if (!best || best.score < SUGGEST_THRESHOLD) return null

    return {
      fromIdentityId: best.identityId,
      fromName: best.displayName,
      toName: typeof nameRaw === 'string' ? nameRaw.trim() : '',
      confidence: best.score,
      signals: best.signals
    }
  }

  /** 手动合并 A → B：alias 与 session 全部转到 B，A 标记 merged_into。 */
  merge(fromId: string, toId: string): void {
    if (fromId === toId) return
    const from = this.requireIdentity(fromId)
    const target = this.resolveMergedTarget(toId)
    if (from.id === target.id) return

    this.database.transaction(() => {
      const aliases = this.database.all<AliasRow>(
        'SELECT * FROM name_alias WHERE identity_id = ?',
        from.id
      )
      for (const alias of aliases) {
        const existing = this.database.get<AliasRow>(
          'SELECT * FROM name_alias WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
          target.id,
          alias.name_norm,
          alias.clan_norm
        )
        if (existing) {
          // 两边都有同一条别名：合并计数，取更早的首次与更晚的末次。
          this.database.run(
            'UPDATE name_alias SET seen_count = ?, first_seen_at = ?, last_seen_at = ? WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
            Number(existing.seen_count) + Number(alias.seen_count),
            existing.first_seen_at <= alias.first_seen_at ? existing.first_seen_at : alias.first_seen_at,
            existing.last_seen_at >= alias.last_seen_at ? existing.last_seen_at : alias.last_seen_at,
            target.id,
            alias.name_norm,
            alias.clan_norm
          )
          this.database.run(
            'DELETE FROM name_alias WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
            from.id,
            alias.name_norm,
            alias.clan_norm
          )
          continue
        }
        this.database.run(
          'UPDATE name_alias SET identity_id = ? WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
          target.id,
          from.id,
          alias.name_norm,
          alias.clan_norm
        )
      }

      // 会话也一起搬走：合并语义是「历史合并」，只搬 alias 会让旧会话挂在墓碑 id 上。
      this.database.run(
        'UPDATE identity_session SET identity_id = ? WHERE identity_id = ?',
        target.id,
        from.id
      )

      this.database.run(
        'UPDATE player_identity SET merged_into = ?, display_name = ? WHERE id = ?',
        target.id,
        target.display_name || from.display_name,
        from.id
      )
    })
  }

  /** 拆分：把某条 alias 移到新 identity，返回新 identity 的 id。 */
  split(identityId: string, nameNorm: string, clanNorm: string): string {
    const source = this.requireIdentity(identityId)
    const name = normalizeName(nameNorm)
    const clan = normalizeClan(clanNorm)
    const alias = this.database.get<AliasRow>(
      'SELECT * FROM name_alias WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
      source.id,
      name,
      clan
    )
    if (!alias) {
      throw new Error('别名不存在：' + name + '/' + clan)
    }

    const newIdentityId = this.newId()
    const createdAt = this.now().toISOString()
    this.database.transaction(() => {
      this.database.run(
        'INSERT INTO player_identity(id, display_name, created_at, merged_into) VALUES (?, ?, ?, NULL)',
        newIdentityId,
        alias.name_raw,
        createdAt
      )
      this.database.run(
        'UPDATE name_alias SET identity_id = ? WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
        newIdentityId,
        source.id,
        name,
        clan
      )
    })
    return newIdentityId
  }

  /** 查询某 identity 的全部别名。 */
  aliases(identityId: string): NameAlias[] {
    return this.database
      .all<AliasRow>(
        'SELECT * FROM name_alias WHERE identity_id = ? ORDER BY last_seen_at DESC, seen_count DESC',
        identityId
      )
      .map(toAlias)
  }

  /** 按名字模糊查 identity（大小写、全角、零宽都不敏感）。 */
  search(query: string, limit = 20): IdentityRef[] {
    const needle = normalizeName(query)
    if (!needle) return []
    const pattern = '%' + needle.replace(/[%_\\]/g, '\\$&') + '%'
    const rows = this.database.all<AliasRow & { display_name: string }>(
      "SELECT a.*, i.display_name FROM name_alias a JOIN player_identity i ON i.id = a.identity_id " +
        "WHERE i.merged_into IS NULL AND (a.name_norm LIKE ? ESCAPE '\\' OR i.display_name LIKE ? ESCAPE '\\') " +
        'ORDER BY a.last_seen_at DESC LIMIT ?',
      pattern,
      pattern,
      Math.max(1, limit * 4)
    );

    const seen = new Set<string>()
    const results: IdentityRef[] = []
    for (const row of rows) {
      if (seen.has(row.identity_id)) continue
      seen.add(row.identity_id)
      results.push({
        identityId: row.identity_id,
        displayName: row.display_name || row.name_raw,
        clan: row.clan_norm,
        confidence: 1,
        isNew: false
      })
      if (results.length >= Math.max(1, limit)) break
    }
    return results
  }

  private requireIdentity(identityId: string): IdentityRow {
    const row = this.database.get<IdentityRow>(
      'SELECT * FROM player_identity WHERE id = ?',
      identityId
    )
    if (!row) {
      throw new Error('identity 不存在：' + identityId)
    }
    return row
  }

  private resolveMergedTarget(identityId: string): IdentityRow {
    let current = this.requireIdentity(identityId)
    const visited = new Set<string>([current.id])
    while (current.merged_into) {
      if (visited.has(current.merged_into)) break
      const next = this.database.get<IdentityRow>(
        'SELECT * FROM player_identity WHERE id = ?',
        current.merged_into
      )
      if (!next) break
      visited.add(next.id)
      current = next
    }
    return current
  }

  /** 同名但（可能）不同战队：取最近一次观测到的那个 identity。 */
  private findIdentityByExactName(nameNorm: string): string | null {
    if (!nameNorm) return null
    const row = this.database.get<{ identity_id: string }>(
      'SELECT a.identity_id FROM name_alias a JOIN player_identity i ON i.id = a.identity_id ' +
        'WHERE a.name_norm = ? AND i.merged_into IS NULL ' +
        'ORDER BY a.seen_count DESC, a.last_seen_at DESC LIMIT 1',
      nameNorm
    )
    return row?.identity_id ?? null
  }

  private findIdentityByAlias(nameNorm: string, clanNorm: string): string | null {
    const row = this.database.get<{ identity_id: string }>(
      'SELECT a.identity_id FROM name_alias a JOIN player_identity i ON i.id = a.identity_id ' +
        'WHERE a.name_norm = ? AND a.clan_norm = ? AND i.merged_into IS NULL LIMIT 1',
      nameNorm,
      clanNorm
    )
    return row?.identity_id ?? null
  }

  /** 命中已有 identity：刷新 alias 观测计数与展示名。 */
  private touchAlias(
    identityId: string,
    nameNorm: string,
    nameRaw: string,
    clanNorm: string,
    clanRaw: string,
    confidence: number
  ): IdentityRef {
    const timestamp = this.now().toISOString()
    const identity = this.resolveMergedTarget(identityId)

    this.database.transaction(() => {
      const existing = this.database.get<AliasRow>(
        'SELECT * FROM name_alias WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
        identity.id,
        nameNorm,
        clanNorm
      )
      if (existing) {
        this.database.run(
          'UPDATE name_alias SET seen_count = seen_count + 1, last_seen_at = ?, name_raw = ? ' +
            'WHERE identity_id = ? AND name_norm = ? AND clan_norm = ?',
          timestamp,
          nameRaw,
          identity.id,
          nameNorm,
          clanNorm
        )
      } else {
        this.database.run(
          'INSERT INTO name_alias(identity_id, name_norm, name_raw, clan_norm, first_seen_at, last_seen_at, seen_count) ' +
            'VALUES (?, ?, ?, ?, ?, ?, 1)',
          identity.id,
          nameNorm,
          nameRaw,
          clanNorm,
          timestamp,
          timestamp
        )
      }
      if (identity.display_name !== nameRaw) {
        this.database.run(
          'UPDATE player_identity SET display_name = ? WHERE id = ?',
          nameRaw,
          identity.id
        )
      }
    })

    return {
      identityId: identity.id,
      displayName: nameRaw || identity.display_name,
      clan: clanRaw,
      confidence,
      isNew: false
    }
  }

  private createIdentity(displayName: string, clan: string): string {
    const identityId = this.newId()
    const createdAt = this.now().toISOString()
    const nameNorm = normalizeName(displayName)
    const clanNorm = normalizeClan(clan)

    this.database.transaction(() => {
      this.database.run(
        'INSERT INTO player_identity(id, display_name, created_at, merged_into) VALUES (?, ?, ?, NULL)',
        identityId,
        displayName,
        createdAt
      )
      if (nameNorm) {
        this.database.run(
          'INSERT INTO name_alias(identity_id, name_norm, name_raw, clan_norm, first_seen_at, last_seen_at, seen_count) ' +
            'VALUES (?, ?, ?, ?, ?, ?, 1)',
          identityId,
          nameNorm,
          displayName,
          clanNorm,
          createdAt,
          createdAt
        )
      }
    })
    return identityId
  }

  /** 按 4.2 的信号给所有候选身份打分，返回最高分。 */
  private bestRenameCandidate(
    nameNorm: string,
    clanNorm: string,
    context: RenameContext
  ): { identityId: string; displayName: string; score: number; signals: string[] } | null {
    const candidates = this.collectCandidates(nameNorm, clanNorm)
    if (candidates.size === 0) return null

    const vanishedNorm = context.vanishedName ? normalizeName(context.vanishedName) : ''
    let best: {
      identityId: string
      displayName: string
      score: number
      signals: string[]
    } | null = null

    for (const [identityId, identity] of candidates) {
      const aliasRows = this.database.all<AliasRow>(
        'SELECT * FROM name_alias WHERE identity_id = ?',
        identityId
      )
      const signals: string[] = []
      let score = 0

      if (clanNorm && aliasRows.some((row) => row.clan_norm === clanNorm)) {
        score += IDENTITY_SIGNAL_WEIGHTS.sameClan
        signals.push('same-clan')
      }

      const vanishedHit =
        vanishedNorm !== '' &&
        nameNorm !== vanishedNorm &&
        aliasRows.some((row) => row.name_norm === vanishedNorm)
      if (vanishedHit) {
        score += IDENTITY_SIGNAL_WEIGHTS.vanished
        signals.push('vanished')
      }

      let similarity = 0
      for (const row of aliasRows) {
        if (row.name_norm === nameNorm) {
          similarity = 1
          break
        }
        similarity = Math.max(similarity, nameSimilarity(row.name_norm, nameNorm))
      }
      if (similarity > NAME_SIMILARITY_THRESHOLD) {
        score += IDENTITY_SIGNAL_WEIGHTS.nameSimilarity
        signals.push('name-similarity')
      }

      // 「曾在同一 session 出现过」：必须有 version 才能判断窗口重叠，
      // 只凭「这个人在同一台服务器打过」不算证据 —— 历史同服 ≠ 同时在线。
      if (context.serverKey && typeof context.version === 'number') {
        const shared = this.database.get<{ hit: number }>(
          'SELECT 1 AS hit FROM identity_session ' +
            'WHERE identity_id = ? AND server_key = ? AND started_version <= ? ' +
            'AND (ended_version IS NULL OR ended_version >= ?) LIMIT 1',
          identityId,
          context.serverKey,
          context.version,
          context.version
        )
        if (shared) {
          score += IDENTITY_SIGNAL_WEIGHTS.sharedServer
          signals.push('shared-server')
        }
      }

      if (score <= 0) continue
      const capped = Math.min(1, Math.round(score * 100) / 100)
      if (!best || capped > best.score) {
        best = { identityId, displayName: identity.display_name, score: capped, signals }
      }
    }

    return best
  }

  /**
   * 候选池：同名别名 ∪ 同战区别名 ∪ 最近活跃别名（上限 FUZZY_POOL_LIMIT）。
   * 已合并的身份不参与，避免把新观测挂到墓碑上。
   */
  private collectCandidates(nameNorm: string, clanNorm: string): Map<string, IdentityRow> {
    const rows = this.database.all<IdentityRow>(
      'SELECT i.* FROM player_identity i WHERE i.merged_into IS NULL AND (' +
        '  EXISTS (SELECT 1 FROM name_alias a WHERE a.identity_id = i.id AND a.name_norm = ?)' +
        '  OR EXISTS (SELECT 1 FROM name_alias a WHERE a.identity_id = i.id AND a.clan_norm = ? AND a.clan_norm <> \'\')' +
        '  OR i.id IN (SELECT a2.identity_id FROM name_alias a2 ORDER BY a2.last_seen_at DESC LIMIT ?)' +
        ')',
      nameNorm,
      clanNorm,
      FUZZY_POOL_LIMIT
    )
    const map = new Map<string, IdentityRow>()
    for (const row of rows) map.set(row.id, row)
    return map
  }

  // ── 会话：阶段 D 的 PresenceEngine 会接管这些，这里先给可测的最小接口 ──────

  /** 开一条会话，返回自增 id。 */
  openSession(identityId: string, input: IdentitySessionInput): number {
    const identity = this.resolveMergedTarget(identityId)
    const result = this.database.db
      .prepare(
        'INSERT INTO identity_session(identity_id, server_key, server_name, map, game_type, ' +
          'started_version, ended_version, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL)'
      )
      .run(
        identity.id,
        input.serverKey,
        input.serverName ?? '',
        input.map ?? '',
        input.gameType ?? '',
        input.startedVersion,
        this.now().toISOString()
      )
    return Number(result.lastInsertRowid)
  }

  /** 关闭该 identity 下所有未结束的会话，返回关闭条数。 */
  closeSessions(identityId: string, endedVersion: number): number {
    const rows = this.database.all<{ id: number }>(
      'SELECT id FROM identity_session WHERE identity_id = ? AND ended_version IS NULL',
      identityId
    )
    const endedAt = this.now().toISOString()
    this.database.transaction(() => {
      for (const row of rows) {
        this.database.run(
          'UPDATE identity_session SET ended_version = ?, ended_at = ? WHERE id = ?',
          endedVersion,
          endedAt,
          Number(row.id)
        )
      }
    })
    return rows.length
  }

  /** 某 identity 的会话（最新在前）。 */
  sessionsOf(identityId: string): IdentitySession[] {
    return this.database
      .all<SessionRow>(
        'SELECT * FROM identity_session WHERE identity_id = ? ORDER BY started_version DESC, id DESC',
        identityId
      )
      .map(toSession)
  }
}
