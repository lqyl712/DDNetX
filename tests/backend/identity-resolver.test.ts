import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, MIGRATIONS } from '../../src-electron/services/Database'
import { openAppDatabase } from '../../src-electron/services/DatabaseBootstrap'
import { IdentityResolver } from '../../src-electron/services/identity/Resolver'
import {
  levenshtein,
  nameSimilarity,
  normalizeClan,
  normalizeName
} from '../../src-electron/services/identity/normalize'

const temporaryDirectories: string[] = []

/** 与 Database.ts 内部一致：迁移记录的 checksum。 */
function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      // Windows 上 WAL/-shm 句柄偶尔还没释放；临时目录残留不影响断言结果。
    }
  }
})

/** 固定时钟 + 递增 id，让断言的字符串可预期（uuid 每次不同，不便比对）。 */
function createResolver(): { database: AppDatabase; resolver: IdentityResolver } {
  const database = new AppDatabase(':memory:')
  let clock = 0
  let sequence = 0
  const resolver = new IdentityResolver(database, {
    now: () => new Date(Date.UTC(2026, 11, 8, 0, 0, clock++)),
    newId: () => `id-${++sequence}`
  })
  return { database, resolver }
}

function identityCount(database: AppDatabase): number {
  return Number(
    database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count ?? 0
  )
}

function aliasCount(database: AppDatabase): number {
  return Number(
    database.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count ?? 0
  )
}

describe('验收 1：同一玩家多次观测 → 1 个 identity', () => {
  it('重复观测只累加 seen_count，不新建 identity', () => {
    const { database, resolver } = createResolver()

    const first = resolver.resolve('青沐', 'D')
    const second = resolver.resolve('青沐', 'D')
    const third = resolver.resolve('青沐', 'D')

    expect(first.isNew).toBe(true)
    expect(second.isNew).toBe(false)
    expect(third.identityId).toBe(first.identityId)
    expect(identityCount(database)).toBe(1)
    expect(aliasCount(database)).toBe(1)
    expect(resolver.aliases(first.identityId)[0]?.seenCount).toBe(3)
    expect(second.confidence).toBe(1)
    database.close()
  })

  it('display_name 保留最近一次原始写法（展示用 raw，不用 norm）', () => {
    const { database, resolver } = createResolver()
    const ref = resolver.resolve('青沐', 'D')
    resolver.resolve('青沐 ', 'D')

    expect(
      database.get<{ display_name: string }>('SELECT display_name FROM player_identity WHERE id = ?', ref.identityId)
        ?.display_name
    ).toBe('青沐')
    database.close()
  })
})

describe('验收 2（E3）：改名 → 1 identity / 2 alias / 会话不断裂', () => {
  it('同 clan 改名 + 旧名消失：自动沿用同一 identity，会话不断裂', () => {
    const { database, resolver } = createResolver()

    const before = resolver.resolve('青沐', 'D')
    const sessionId = resolver.openSession(before.identityId, {
      serverKey: '101.35.1.1:8303',
      serverName: 'DDNet CHN',
      map: 'Kinta',
      gameType: 'DDNet',
      startedVersion: 1
    })

    // 候选（只提示，未达 0.9）
    const candidate = resolver.detectRename('青沐沐', 'D', {
      serverKey: '101.35.1.1:8303',
      vanishedName: '青沐'
    })
    expect(candidate?.fromIdentityId).toBe(before.identityId)

    // 打满 0.9：同 clan(+0.4) + 旧名消失(+0.3) + 名字相似(+0.2)
    const after = resolver.resolve('青沐沐', 'D', {
      serverKey: '101.35.1.1:8303',
      vanishedName: '青沐'
    })

    expect(after.identityId).toBe(before.identityId)
    expect(after.isNew).toBe(false)
    expect(identityCount(database)).toBe(1)
    expect(aliasCount(database)).toBe(2)

    const names = resolver
      .aliases(before.identityId)
      .map((alias) => alias.nameNorm)
      .sort()
    expect(names).toEqual(['青沐', '青沐沐'])

    // 会话仍挂在这个 identity 上 —— 这就是 E3 的核心：改名不断裂时间线。
    const sessions = resolver.sessionsOf(after.identityId)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.id).toBe(sessionId)
    expect(sessions[0]?.serverKey).toBe('101.35.1.1:8303')
    database.close()
  })

  it('改名后可换 clan：旧 alias 仍在同一 identity 下', () => {
    const { database, resolver } = createResolver()
    const before = resolver.resolve('坏tee清棠', '坏tee')
    const after = resolver.resolve('清棠', '坏tee')

    // 名字不同 + clan 相同 = 只有 0.2 分，不自动合并；这属于「提示确认」区间。
    expect(after.identityId).not.toBe(before.identityId)
    expect(identityCount(database)).toBe(2)

    // 用户确认后手动合并，历史归位。
    resolver.merge(before.identityId, after.identityId)
    expect(resolver.aliases(after.identityId)).toHaveLength(2)
    expect(identityCount(database)).toBe(2) // 旧行保留为墓碑（merged_into），不删除
    database.close()
  })
})

describe('验收 3：大小写不同视为同一人', () => {
  it('Alice / alice / ALICE 落到同一个 identity', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('Alice', 'T')
    const b = resolver.resolve('alice', 't')
    const c = resolver.resolve('ALICE', 'T')

    expect(b.identityId).toBe(a.identityId)
    expect(c.identityId).toBe(a.identityId)
    expect(identityCount(database)).toBe(1)
    expect(aliasCount(database)).toBe(1)
    database.close()
  })

  it('全角与零宽字符不制造新 identity', () => {
    const { database, resolver } = createResolver()
    const zeroWidthSpace = String.fromCharCode(0x200b)
    const a = resolver.resolve('坏tee', 'ABC')
    // 全角战队 + 名字里插零宽空格 + 首尾空白：规范化后仍是同一条 alias
    const b = resolver.resolve(' ' + zeroWidthSpace + '坏tee ', 'ＡＢＣ')

    expect(b.identityId).toBe(a.identityId)
    expect(identityCount(database)).toBe(1)
    expect(aliasCount(database)).toBe(1)
    database.close()
  })
})

describe('验收 4：clan 变化不视为换人（名字相同）', () => {
  it('同名字换战队 → 仍是同一 identity，新增 alias 记录新战队', () => {
    const { database, resolver } = createResolver()
    const before = resolver.resolve('悠游星', 'Axiom')
    const after = resolver.resolve('悠游星', 'Z-Gen')

    expect(after.identityId).toBe(before.identityId)
    expect(after.isNew).toBe(false)
    expect(identityCount(database)).toBe(1)
    // 两个 clan 两条 alias：战队变化本身是有价值的历史
    expect(aliasCount(database)).toBe(2)
    database.close()
  })

  it('去掉战队（clan 变空）也不换人', () => {
    const { database, resolver } = createResolver()
    const before = resolver.resolve('青沐', 'D')
    const after = resolver.resolve('青沐', '')

    expect(after.identityId).toBe(before.identityId)
    expect(identityCount(database)).toBe(1)
    database.close()
  })
})

describe('验收 5：手动 merge 后两条 alias 归一个 identity', () => {
  it('merge 搬迁 alias 与 session，来源标记 merged_into', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('旧名', 'D')
    const b = resolver.resolve('新名', 'X')

    resolver.openSession(a.identityId, { serverKey: 'srv-a', startedVersion: 1 })
    resolver.openSession(b.identityId, { serverKey: 'srv-b', startedVersion: 2 })

    resolver.merge(a.identityId, b.identityId)

    const merged = resolver.aliases(b.identityId).map((alias) => alias.nameNorm).sort()
    expect(merged).toEqual(['新名', '旧名'].sort())
    expect(resolver.aliases(a.identityId)).toHaveLength(0)

    // 会话跟着走
    expect(resolver.sessionsOf(b.identityId)).toHaveLength(2)
    expect(resolver.sessionsOf(a.identityId)).toHaveLength(0)

    const tombstone = database.get<{ merged_into: string | null; display_name: string }>(
      'SELECT merged_into, display_name FROM player_identity WHERE id = ?',
      a.identityId
    )
    expect(tombstone?.merged_into).toBe(b.identityId)
    database.close()
  })

  it('merge 后旧名再次被观测，落到目标 identity 而不是墓碑', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('旧名', 'D')
    const b = resolver.resolve('新名', 'X')
    resolver.merge(a.identityId, b.identityId)

    const again = resolver.resolve('旧名', 'D')
    expect(again.identityId).toBe(b.identityId)
    expect(identityCount(database)).toBe(2)
    database.close()
  })

  it('merge 两侧有同名 alias 时合并计数而不是撞主键', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('同名', '')
    const b = resolver.resolve('别的', '')
    resolver.resolve('同名', '')

    // 手工制造「目标侧已有同名 alias」的局面：把同名 alias 复制到 b
    database.run(
      'INSERT INTO name_alias(identity_id, name_norm, name_raw, clan_norm, first_seen_at, last_seen_at, seen_count) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      b.identityId,
      '同名',
      '同名',
      '',
      '2026-01-01T00:00:00.000Z',
      '2026-06-01T00:00:00.000Z',
      5
    )

    resolver.merge(a.identityId, b.identityId)

    const rows = resolver.aliases(b.identityId)
    const sameName = rows.filter((row) => row.nameNorm === '同名')
    expect(sameName).toHaveLength(1)
    // 来源侧 seen_count = 2（两次观测），目标侧 5，合并后 7
    expect(sameName[0]?.seenCount).toBe(7)
    database.close()
  })

  it('merge 自己能安全重入', () => {
    const { resolver } = createResolver()
    const a = resolver.resolve('甲', '')
    expect(() => resolver.merge(a.identityId, a.identityId)).not.toThrow()
  })
})

describe('验收 6：手动 split 后历史分离', () => {
  it('split 把指定 alias 移到新 identity', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('青沐', 'D')
    resolver.resolve('青沐沐', 'D', { serverKey: 'srv', vanishedName: '青沐' })

    expect(resolver.aliases(a.identityId)).toHaveLength(2)

    const newId = resolver.split(a.identityId, '青沐沐', 'D')

    expect(newId).not.toBe(a.identityId)
    expect(resolver.aliases(a.identityId).map((alias) => alias.nameNorm)).toEqual(['青沐'])
    expect(resolver.aliases(newId).map((alias) => alias.nameNorm)).toEqual(['青沐沐'])
    expect(identityCount(database)).toBe(2)

    const created = database.get<{ display_name: string; merged_into: string | null }>(
      'SELECT display_name, merged_into FROM player_identity WHERE id = ?',
      newId
    )
    expect(created?.display_name).toBe('青沐沐')
    expect(created?.merged_into).toBeNull()
    database.close()
  })

  it('split 之后两条 alias 各自独立继续观测', () => {
    const { resolver } = createResolver()
    const a = resolver.resolve('青沐', 'D')
    resolver.resolve('青沐沐', 'D', { serverKey: 'srv', vanishedName: '青沐' })
    const newId = resolver.split(a.identityId, '青沐沐', 'D')

    expect(resolver.resolve('青沐', 'D').identityId).toBe(a.identityId)
    expect(resolver.resolve('青沐沐', 'D').identityId).toBe(newId)
  })

  it('split 不存在的 alias 会报错，且不留半个 identity', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('青沐', 'D')
    const before = identityCount(database)

    expect(() => resolver.split(a.identityId, '不存在', '')).toThrow()
    expect(identityCount(database)).toBe(before)
    database.close()
  })
})

describe('验收 7：同名同 clan 的两个人（已知局限，锁定行为）', () => {
  /**
   * 这不是「想要的」行为，而是 DDNet 只有名字这一个弱标识时的必然结果。
   * IDENTITY-DESIGN.md 4.3 已把它列为已知局限，靠手动 split 兜底。
   * 用测试锁住，避免以后有人误以为它是 bug 而随手改坏 split。
   */
  it('同名同 clan 的两次观测会被合并成一个人（当前已知局限）', () => {
    const { database, resolver } = createResolver()
    const first = resolver.resolve('同名玩家', 'D')
    const second = resolver.resolve('同名玩家', 'D')

    expect(second.identityId).toBe(first.identityId)
    expect(identityCount(database)).toBe(1)

    // 局限的兜底手段：split 出一条 alias 就能把两条历史分开。
    // 因为主键是 (identity_id, name_norm, clan_norm)，同名同 clan 只有一条 alias，
    // 这种情况下必须用 merge 的反向操作 —— 目前契约里没有「强制克隆」，
    // 所以这里只断言「记录被合并」这一事实。
    expect(resolver.aliases(first.identityId)).toHaveLength(1)
    database.close()
  })

  it('同名不同 clan 的两个人会先合并，可用 split 分开', () => {
    const { database, resolver } = createResolver()
    // 两个叫「艾伦」的人，第一个在 Axiom，第二个在 Z-Gen
    const first = resolver.resolve('艾伦', 'Axiom')
    const second = resolver.resolve('艾伦', 'Z-Gen')

    // 当前策略：同名即同一人（clan 是弱信号），所以第二条落到同一个 identity。
    expect(second.identityId).toBe(first.identityId)
    expect(identityCount(database)).toBe(1)
    expect(aliasCount(database)).toBe(2)

    // 用户发现是两个人 → split 把第二条 alias 拿出来
    const separated = resolver.split(first.identityId, '艾伦', 'Z-Gen')
    expect(resolver.aliases(separated)).toHaveLength(1)
    expect(resolver.resolve('艾伦', 'Z-Gen').identityId).toBe(separated)
    expect(identityCount(database)).toBe(2)
    database.close()
  })
})

describe('验收 8：normalizeName / normalizeClan 边界', () => {
  it('全角 → 半角（NFKC）', () => {
    expect(normalizeName('ＡＢＣ')).toBe('abc')
    expect(normalizeName('１２３')).toBe('123')
    expect(normalizeClan('ＢＯＳＳ')).toBe('boss')
  })

  it('去零宽字符', () => {
    const zeroWidthSpace = String.fromCharCode(0x200b)
    const zeroWidthJoiner = String.fromCharCode(0x200d)
    const byteOrderMark = String.fromCharCode(0xfeff)
    expect(normalizeName('青' + zeroWidthSpace + '沐')).toBe('青沐')
    expect(normalizeName('青' + zeroWidthJoiner + '沐')).toBe('青沐')
    expect(normalizeName(byteOrderMark + '青沐')).toBe('青沐')
  })

  it('trim 前后空白，但保留内部空格（DDNet 允许名字含空格）', () => {
    expect(normalizeName('  青沐  ')).toBe('青沐')
    expect(normalizeName('坏 tee')).toBe('坏 tee')
    expect(normalizeName('  坏  tee  ')).toBe('坏  tee')
  })

  it('emoji 原样保留（不吞、不转义）', () => {
    expect(normalizeName('🐟魚')).toBe('🐟魚')
    expect(normalizeName('  🐟  ')).toBe('🐟')
    expect(normalizeClan('🌸')).toBe('🌸')
  })

  it('不做拼音转换：「小阳」与「xiaoyang」是两个不同结果', () => {
    expect(normalizeName('小阳')).toBe('小阳')
    expect(normalizeName('xiaoyang')).toBe('xiaoyang')
    expect(normalizeName('小阳')).not.toBe(normalizeName('xiaoyang'))
  })

  it('空串与非字符串输入都退化为空串', () => {
    expect(normalizeName('')).toBe('')
    expect(normalizeName('   ')).toBe('')
    expect(normalizeClan('')).toBe('')
    expect(normalizeName(undefined as unknown as string)).toBe('')
    expect(normalizeClan(null as unknown as string)).toBe('')
  })

  it('编辑距离与相似度', () => {
    expect(levenshtein('', '')).toBe(0)
    expect(levenshtein('abc', 'abc')).toBe(0)
    expect(levenshtein('青沐', '青沐沐')).toBe(1)
    expect(levenshtein('kitten', 'sitting')).toBe(3)
    expect(nameSimilarity('青沐', '青沐')).toBe(1)
    expect(nameSimilarity('青沐', '青沐沐')).toBeCloseTo(2 / 3, 5)
    expect(nameSimilarity('', 'abc')).toBe(0)
    expect(nameSimilarity('', '')).toBe(1)
  })
})

describe('验收 9：detectRename 置信度打分', () => {
  it('同 clan + 同服务器消失 = 0.7（提示，不自动合并）', () => {
    const { database, resolver } = createResolver()
    const before = resolver.resolve('青沐', 'D')
    resolver.openSession(before.identityId, { serverKey: 'srv-1', startedVersion: 1 })

    // 「青沐」→「沐青」：编辑距离 2，相似度 0，所以只有 clan 0.4 + 消失 0.3
    const candidate = resolver.detectRename('沐青', 'D', {
      serverKey: 'srv-1',
      vanishedName: '青沐'
    })

    expect(candidate).not.toBeNull()
    expect(candidate?.confidence).toBe(0.7)
    expect(candidate?.signals).toEqual(['same-clan', 'vanished'])
    expect(candidate?.fromIdentityId).toBe(before.identityId)

    // 0.7 落在 0.6–0.9：resolve 不会自动合并，必须用户确认
    const resolved = resolver.resolve('沐青', 'D')
    expect(resolved.identityId).not.toBe(before.identityId)
    expect(identityCount(database)).toBe(2)
    database.close()
  })

  it('同 clan + 消失 + 名字相似 = 0.9（自动合并）', () => {
    const { database, resolver } = createResolver()
    const before = resolver.resolve('青沐', 'D')
    resolver.openSession(before.identityId, { serverKey: 'srv-1', startedVersion: 1 })

    const candidate = resolver.detectRename('青沐沐', 'D', {
      serverKey: 'srv-1',
      vanishedName: '青沐'
    })
    expect(candidate?.confidence).toBe(0.9)
    expect(candidate?.signals).toEqual(['same-clan', 'vanished', 'name-similarity'])

    const resolved = resolver.resolve('青沐沐', 'D', {
      serverKey: 'srv-1',
      vanishedName: '青沐'
    })
    expect(resolved.identityId).toBe(before.identityId)
    expect(resolved.confidence).toBe(0.9)
    expect(identityCount(database)).toBe(1)
    database.close()
  })

  it('四个信号全中 = 1.0（封顶，不会超过 1）', () => {
    const { resolver } = createResolver()
    const before = resolver.resolve('青沐', 'D')
    resolver.openSession(before.identityId, { serverKey: 'srv-1', startedVersion: 1 })

    const candidate = resolver.detectRename('青沐沐', 'D', {
      serverKey: 'srv-1',
      version: 5,
      vanishedName: '青沐'
    })
    // 0.4 + 0.3 + 0.2 = 0.9，shared-server（会话窗口重叠）再加 0.1 封顶到 1.0
    expect(candidate?.confidence).toBe(1)
    expect(candidate?.signals).toContain('shared-server')
  })

  it('只有同 clan = 0.4，低于 0.6 返回 null', () => {
    const { resolver } = createResolver()
    resolver.resolve('青沐', 'D')

    const candidate = resolver.detectRename('完全不同的名字', 'D')
    expect(candidate).toBeNull()
  })

  it('没有任何共同信号 → null，且 resolve 新建 identity', () => {
    const { database, resolver } = createResolver()
    resolver.resolve('青沐', 'D')
    const resolved = resolver.resolve('张三', 'Z')

    expect(resolver.detectRename('张三', 'Z')).toBeNull()
    expect(resolved.isNew).toBe(true)
    expect(identityCount(database)).toBe(2)
    database.close()
  })

  it('已合并的 identity 不再作为改名候选', () => {
    const { resolver } = createResolver()
    const a = resolver.resolve('旧名', 'D')
    const b = resolver.resolve('新名', 'D')
    resolver.merge(a.identityId, b.identityId)

    const candidate = resolver.detectRename('旧名啊', 'D', { vanishedName: '旧名' })
    if (candidate) {
      expect(candidate.fromIdentityId).toBe(b.identityId)
    }
  })
})

describe('search 与 ALIAS 查询', () => {
  it('模糊查找对大小写/全角/零宽不敏感', () => {
    const { database, resolver } = createResolver()
    const ref = resolver.resolve('Alice', 'T')

    expect(resolver.search('ali').map((hit) => hit.identityId)).toEqual([ref.identityId])
    expect(resolver.search('ALICE').map((hit) => hit.identityId)).toEqual([ref.identityId])
    expect(resolver.search('')).toEqual([])
    database.close()
  })

  it('merged 的 identity 不出现在 search 结果里', () => {
    const { database, resolver } = createResolver()
    const a = resolver.resolve('旧甲', '')
    const b = resolver.resolve('新乙', '')
    resolver.merge(a.identityId, b.identityId)

    const hits = resolver.search('旧甲')
    expect(hits.map((hit) => hit.identityId)).not.toContain(a.identityId)
    database.close()
  })
})

describe('会话（identity_session）', () => {
  it('openSession / closeSessions / sessionsOf 往返', () => {
    const { database, resolver } = createResolver()
    const ref = resolver.resolve('青沐', 'D')

    resolver.openSession(ref.identityId, {
      serverKey: 'srv-1',
      serverName: 'DDNet CHN',
      map: 'Kinta',
      gameType: 'DDNet',
      startedVersion: 3
    })
    expect(resolver.sessionsOf(ref.identityId)[0]?.endedVersion).toBeNull()

    expect(resolver.closeSessions(ref.identityId, 9)).toBe(1)
    const session = resolver.sessionsOf(ref.identityId)[0]
    expect(session?.startedVersion).toBe(3)
    expect(session?.endedVersion).toBe(9)
    expect(session?.endedAt).not.toBeNull()
    database.close()
  })

  it('外键约束生效：不存在的 identity 不能开会话', () => {
    const { resolver } = createResolver()
    expect(() =>
      resolver.openSession('不存在的-id', { serverKey: 'srv', startedVersion: 1 })
    ).toThrow()
  })
})

describe('v1 → v2 回填（只加表，不改旧表）', () => {
  /** 造一个停在 v5 的旧库，返回文件路径。 */
  function legacyDatabasePath(): string {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'ddnetx-identity-'))
    temporaryDirectories.push(directory)
    const filePath = path.join(directory, 'ddnetx.sqlite3')

    const legacy = new DatabaseSync(filePath)
    legacy.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, ' +
        'checksum TEXT NOT NULL, applied_at TEXT NOT NULL)'
    )
    for (const migration of MIGRATIONS.filter((item) => item.version <= 5)) {
      legacy.exec(migration.sql)
      legacy
        .prepare(
          'INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)'
        )
        .run(migration.version, migration.name, sha256(migration.sql), '2026-01-01T00:00:00.000Z')
    }
    legacy.close()
    return filePath
  }

  function insertLegacyPlayer(filePath: string, name: string, clan: string, at: string): void {
    const legacy = new DatabaseSync(filePath)
    legacy
      .prepare(
        'INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at) ' +
          "VALUES (?, ?, '', '', 1, 'manual', ?, ?)"
      )
      .run(name, clan, at, at)
    legacy.close()
  }

  it('watch_players 逐行生成 identity + alias，用 id 关联不用 name join', () => {
    const filePath = legacyDatabasePath()

    // v1 的唯一索引是 (name NOCASE, clan NOCASE)，挡得住逐字相同；
    // 但挡不住「规范化后相同」的写法差异 —— 这正是必须用 id 关联的原因：
    // 若按名字 join（或按规范化名字 join），这几行会被错配成同一个人。
    insertLegacyPlayer(filePath, '青沐', 'D', '2026-01-01T00:00:00.000Z')
    insertLegacyPlayer(filePath, '青沐 ', 'D ', '2026-01-02T00:00:00.000Z')
    insertLegacyPlayer(filePath, '小阳', '坏tee', '2026-01-03T00:00:00.000Z')

    // 打开旧库 = 迁移 + v1→v2 回填（组合根 openAppDatabase 负责接线）。
    const database = openAppDatabase(filePath)

    const identities = database.all<{ id: string; display_name: string }>(
      'SELECT id, display_name FROM player_identity ORDER BY id'
    )
    expect(identities).toHaveLength(3)
    // id 直接取自 watch_players.id：三行各有各的身份，条数与旧表严格一一对应。
    expect(identities.map((row) => row.id)).toEqual([
      'legacy-watch-1',
      'legacy-watch-2',
      'legacy-watch-3'
    ])

    const aliases = database.all<{
      identity_id: string
      name_norm: string
      name_raw: string
      clan_norm: string
    }>('SELECT identity_id, name_norm, name_raw, clan_norm FROM name_alias ORDER BY identity_id')
    expect(aliases).toHaveLength(3)
    expect(aliases.map((row) => row.identity_id)).toEqual([
      'legacy-watch-1',
      'legacy-watch-2',
      'legacy-watch-3'
    ])
    // 前两行的规范化结果完全相同，却各挂在自己 identity 下 —— 没有错配。
    expect(aliases[0]?.name_norm).toBe('青沐')
    expect(aliases[1]?.name_norm).toBe('青沐')
    expect(aliases[0]?.clan_norm).toBe('d')
    expect(aliases[1]?.clan_norm).toBe('d')
    // name_raw 保留原始写法
    expect(aliases[0]?.name_raw).toBe('青沐')
    expect(aliases[1]?.name_raw).toBe('青沐 ')
    expect(aliases[2]?.name_norm).toBe('小阳')
    expect(aliases[2]?.clan_norm).toBe('坏tee')

    // 旧表原样保留。
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count
    ).toBe(3)
    expect(
      database.get<{ value: string }>(
        "SELECT value FROM app_meta WHERE key = 'identity.backfill.watch_players'"
      )?.value
    ).toBe('3')
    database.close()

    // 二次打开不重复回填（app_meta 标记生效）。
    const reopened = openAppDatabase(filePath)
    expect(
      reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(3)
    expect(
      reopened.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count
    ).toBe(3)
    reopened.close()
  })

  it('空名字的关注条目（只有战队）不写 alias，避免空 name_norm 撞主键', () => {
    const filePath = legacyDatabasePath()
    // settings_ddnet.cfg 里的 'add_friend "" "悠游星"' —— 只有战队。
    insertLegacyPlayer(filePath, '', '悠游星', '2026-01-01T00:00:00.000Z')

    const database = openAppDatabase(filePath)
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    expect(database.get<{ count: number }>('SELECT COUNT(*) AS count FROM name_alias')?.count).toBe(0)
    database.close()
  })

  it('回填后 resolver 能接上旧数据：旧名字直接命中 legacy identity', () => {
    const filePath = legacyDatabasePath()
    insertLegacyPlayer(filePath, '青沐', 'D', '2026-01-01T00:00:00.000Z')

    const database = openAppDatabase(filePath)
    const resolver = new IdentityResolver(database)
    const ref = resolver.resolve('青沐', 'D')

    expect(ref.identityId).toBe('legacy-watch-1')
    expect(ref.isNew).toBe(false)
    expect(
      database.get<{ count: number }>('SELECT COUNT(*) AS count FROM player_identity')?.count
    ).toBe(1)
    database.close()
  })
})
