import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigService, parseFriends, parseIdentity } from '../../src-electron/services/Config'
import { bootstrapLocalData } from '../../src-electron/services/BootstrapData'
import { AppDatabase } from '../../src-electron/services/Database'
import { AppPaths } from '../../src-electron/services/Paths'
import { DEFAULT_SETTINGS, SettingsService, normalizeSettings } from '../../src-electron/services/Settings'
import { WatchlistService } from '../../src-electron/services/Watchlist'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  )
})

describe('配置解析与持久化', () => {
  it('解析 add_friend、玩家名和战队', () => {
    const content = [
      'player_name "ddnet tester"',
      'clan "中文战队"',
      'add_friend "Alice" "AAA"',
      'add_friend "Bob"',
      'add_friend "Alice" "AAA"'
    ].join('\n')

    expect(parseIdentity(content)).toEqual({
      playerName: 'ddnet tester',
      clan: '中文战队'
    })
    expect(parseFriends(content)).toEqual([
      { name: 'Alice', clan: 'AAA' },
      { name: 'Bob', clan: '' }
    ])
  })

  it('同名仅大小写不同时保留大小写更明确的写法', () => {
    expect(parseFriends('add_friend "moshui"\nadd_friend "MoShui"\n')).toEqual([
      { name: 'MoShui', clan: '' }
    ])
    expect(parseFriends('add_friend "MoShui"\nadd_friend "moshui"\n')).toEqual([
      { name: 'MoShui', clan: '' }
    ])
    expect(parseFriends('add_friend "green_bomb"\nadd_friend "green_bomb"\n')).toEqual([
      { name: 'green_bomb', clan: '' }
    ])
  })

  it('config 同步会把已存在的同名大小写修正为配置中的写法', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    await settings.update({ watchlistMode: 'config' })
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, 'add_friend "moshui"\nadd_friend "MoShui"\n', 'utf8')

    const config = new ConfigService(paths)
    const database = new AppDatabase(':memory:')
    const watchlist = new WatchlistService(database, settings, config)
    database.run(
      `INSERT INTO watch_players(name, clan, category, note, enabled, source, created_at, updated_at)
       VALUES ('moshui', '', '', '', 1, 'config', 'now', 'now')`
    )

    const players = await watchlist.list()
    expect(players.map((player) => player.name)).toEqual(['MoShui'])
    database.close()
  })

  it('保存版本化 settings 并只保留最近五份备份', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()

    for (let index = 0; index < 7; index += 1) {
      await settings.update({ playerRefreshSeconds: 120 + index })
    }

    const restored = new SettingsService(paths)
    expect((await restored.load()).playerRefreshSeconds).toBe(126)

    const backupDir = paths.getBackupDir()
    const backups = (await fs.readdir(backupDir)).filter((entry) => entry.endsWith('.bak'))
    expect(backups.length).toBeLessThanOrEqual(5)
  })

  it('presenceRefreshSeconds 越界/非法值被夹紧或回退到默认', () => {
    expect(normalizeSettings({ presenceRefreshSeconds: 1 }).presenceRefreshSeconds).toBe(5)
    expect(normalizeSettings({ presenceRefreshSeconds: 9999 }).presenceRefreshSeconds).toBe(300)
    expect(normalizeSettings({ presenceRefreshSeconds: 12.4 }).presenceRefreshSeconds).toBe(12)
    expect(normalizeSettings({ presenceRefreshSeconds: Number.NaN }).presenceRefreshSeconds).toBe(5)
    expect(normalizeSettings({}).presenceRefreshSeconds).toBe(5)
  })

  it('chatRetentionDays 默认 7，越界夹紧到 [1, 90]，非法/缺失回退 7', () => {
    expect(normalizeSettings({}).chatRetentionDays).toBe(7)
    expect(DEFAULT_SETTINGS.chatRetentionDays).toBe(7)
    expect(normalizeSettings({ chatRetentionDays: 0 }).chatRetentionDays).toBe(1)
    expect(normalizeSettings({ chatRetentionDays: -5 }).chatRetentionDays).toBe(1)
    expect(normalizeSettings({ chatRetentionDays: 1 }).chatRetentionDays).toBe(1)
    expect(normalizeSettings({ chatRetentionDays: 90 }).chatRetentionDays).toBe(90)
    expect(normalizeSettings({ chatRetentionDays: 91 }).chatRetentionDays).toBe(90)
    expect(normalizeSettings({ chatRetentionDays: 999 }).chatRetentionDays).toBe(90)
    expect(normalizeSettings({ chatRetentionDays: Number.NaN }).chatRetentionDays).toBe(7)
    expect(normalizeSettings({ chatRetentionDays: '7' }).chatRetentionDays).toBe(7)
    expect(normalizeSettings({ chatRetentionDays: 12.9 }).chatRetentionDays).toBe(12)
    // 旧字段不受影响。
    expect(normalizeSettings({ chatRetentionDays: 3 }).historyRetentionDays).toBe(90)
  })

  it('旧版 settings.json 缺少 chatRetentionDays 时载入补为 7 天', async () => {
    const paths = await createPaths()
    await fs.mkdir(paths.userDataPath, { recursive: true })
    const { chatRetentionDays: _omit, ...legacySettings } = normalizeSettings({})
    await fs.writeFile(
      paths.getSettingsPath(),
      JSON.stringify({ schemaVersion: 1, configPath: null, settings: legacySettings }, null, 2),
      'utf8'
    )

    const settings = new SettingsService(paths)
    const loaded = await settings.load()
    expect(loaded.chatRetentionDays).toBe(7)
    expect(loaded.historyRetentionDays).toBe(90)
  })

  it('chatRetentionDays 更新后持久化并可重新载入', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    expect((await settings.update({ chatRetentionDays: 14 })).chatRetentionDays).toBe(14)

    const restored = new SettingsService(paths)
    expect((await restored.load()).chatRetentionDays).toBe(14)
  })

  it('直接编辑 settings.json 写入越界 presenceRefreshSeconds 时载入夹紧', async () => {
    const paths = await createPaths()
    await fs.mkdir(paths.userDataPath, { recursive: true })
    const base = normalizeSettings({})
    await fs.writeFile(
      paths.getSettingsPath(),
      JSON.stringify(
        {
          schemaVersion: 1,
          configPath: null,
          settings: { ...base, presenceRefreshSeconds: 2 }
        },
        null,
        2
      ),
      'utf8'
    )

    const settings = new SettingsService(paths)
    expect((await settings.load()).presenceRefreshSeconds).toBe(5)
  })

  it('旧版 settings.json 缺少 joinPreferred 时载入补为 auto', async () => {
    const paths = await createPaths()
    await fs.mkdir(paths.userDataPath, { recursive: true })
    await fs.writeFile(
      paths.getSettingsPath(),
      JSON.stringify(
        {
          schemaVersion: 1,
          configPath: null,
          settings: {
            version: 1,
            locale: 'zh-CN',
            theme: 'dark',
            identity: {
              playerName: '',
              clan: '',
              source: 'manual'
            },
            watchlistMode: 'independent',
            dataSourceMode: 'auto',
            serverRefreshSeconds: 60,
            playerRefreshSeconds: 300,
            mapRefreshSeconds: 3600,
            rankRefreshSeconds: 1800,
            minimizeToTray: true,
            startAtLogin: false,
            notifications: {
              enabled: true,
              online: true,
              offline: true,
              serverChange: true,
              milestones: true,
              finishes: true,
              quietHoursEnabled: false,
              quietHoursStart: '23:00',
              quietHoursEnd: '07:00'
            },
            fullPlayerIndexEnabled: false,
            historyRetentionDays: 90
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const settings = new SettingsService(paths)
    const loaded = await settings.load()
    expect(loaded.joinPreferred).toBe('auto')
    expect(loaded.presenceRefreshSeconds).toBe(5)
    expect(loaded.renameBlacklist).toEqual([{ name: 'Axiom', clan: '' }])
  })

  it('joinPreferred 更新后重新载入保持持久化值', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    expect((await settings.update({ joinPreferred: 'steam' })).joinPreferred).toBe('steam')

    const restored = new SettingsService(paths)
    expect((await restored.load()).joinPreferred).toBe('steam')
  })

  it('检测 settings_ddnet.cfg 的外部哈希冲突', async () => {
    const paths = await createPaths()
    const config = new ConfigService(paths)
    await config.upsertFriend('Alice', 'AAA')

    await fs.writeFile(paths.getCandidatesForDDNetConfig()[0], 'external change\n', 'utf8')
    await expect(config.upsertFriend('Bob')).rejects.toThrow(/已被其他程序修改/)
  })

  it('config 模式可幂等导入 watchlist', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    await settings.update({ watchlistMode: 'config' })

    const config = new ConfigService(paths)
    await config.upsertFriend('Alice', 'AAA')

    const database = new AppDatabase(':memory:')
    const watchlist = new WatchlistService(database, settings, config)
    await watchlist.importFromConfig()
    await watchlist.importFromConfig()

    expect(await watchlist.list()).toHaveLength(1)
    database.close()
  })

  it('config 模式按 name+clan 全量对账且不会误删同名不同 clan', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    await settings.update({ watchlistMode: 'config' })
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(
      configPath,
      'add_friend "Alice" "AAA"\nadd_friend "Alice" "BBB"\nadd_friend "Bob" "BBB"\n',
      'utf8'
    )

    const config = new ConfigService(paths)
    const database = new AppDatabase(':memory:')
    const watchlist = new WatchlistService(database, settings, config)
    await watchlist.importFromConfig()

    await fs.writeFile(configPath, 'add_friend "Alice" "BBB"\nadd_friend "Carol" "CCC"\n', 'utf8')
    config.clearCache()

    const reconciled = await watchlist.list()
    expect(reconciled.map((player) => `${player.name}:${player.clan}`).sort()).toEqual([
      'Alice:BBB',
      'Carol:CCC'
    ])
    database.close()
  })

  it('replaceFriend 只替换精确 name+clan 且单次写回', async () => {
    const paths = await createPaths()
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(
      configPath,
      'add_friend "Alice" "AAA"\nadd_friend "Alice" "BBB"\n',
      'utf8'
    )

    const config = new ConfigService(paths)
    await config.replaceFriend(
      { name: 'Alice', clan: 'AAA' },
      { name: 'Alice', clan: 'CCC' }
    )

    const content = await fs.readFile(configPath, 'utf8')
    expect(content).toContain('add_friend "Alice" "BBB"')
    expect(content).toContain('add_friend "Alice" "CCC"')
    expect(content).not.toContain('add_friend "Alice" "AAA"')
  })

  it('settings 持久化失败时保留旧内存配置', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths, async () => {
      throw new Error('write failed')
    })
    await settings.load()

    await expect(settings.update({ startAtLogin: true })).rejects.toThrow('write failed')
    expect(settings.get().startAtLogin).toBe(false)
  })

  it('星标和星组持久化，并按 starred/starGroup/name 排序', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    const databasePath = paths.getDatabasePath()
    let database = new AppDatabase(databasePath)
    let watchlist = new WatchlistService(database, settings, new ConfigService(paths))

    await watchlist.add({ name: 'Bob', starred: false, starGroup: 'A' })
    await watchlist.add({ name: 'Alice', starred: true, starGroup: 'B' })
    await watchlist.add({ name: 'Carol', starred: true, starGroup: 'A' })
    database.close()

    database = new AppDatabase(databasePath)
    watchlist = new WatchlistService(database, settings, new ConfigService(paths))
    const players = await watchlist.list()
    expect(players.map((player) => player.name)).toEqual(['Carol', 'Alice', 'Bob'])
    expect(players.find((player) => player.name === 'Carol')).toMatchObject({
      starred: true,
      starGroup: 'A'
    })
    database.close()
  })

  it('config 同步保留已有星标和星组', async () => {
    const paths = await createPaths()
    const settings = new SettingsService(paths)
    await settings.load()
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, 'add_friend "Alice" "AAA"\n', 'utf8')
    await settings.update({ watchlistMode: 'config' })

    const config = new ConfigService(paths)
    const database = new AppDatabase(':memory:')
    const watchlist = new WatchlistService(database, settings, config)
    const imported = await watchlist.importFromConfig()
    const alice = imported.find((player) => player.name === 'Alice')
    expect(alice).toBeDefined()

    await watchlist.update(alice!.id, { starred: true, starGroup: 'VIP' })
    await fs.writeFile(configPath, 'add_friend "Alice" "AAA"\nadd_friend "Bob" "BBB"\n', 'utf8')
    config.clearCache()

    const synced = await watchlist.list()
    expect(synced.find((player) => player.name === 'Alice')).toMatchObject({
      starred: true,
      starGroup: 'VIP'
    })
    expect(synced.find((player) => player.name === 'Bob')).toMatchObject({
      starred: false,
      starGroup: ''
    })
    database.close()
  })

  it('写回保留 CRLF 和末尾空行', async () => {
    const paths = await createPaths()
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(
      configPath,
      'player_name "Alice"\r\nadd_friend "Bob"\r\n\r\n',
      'utf8'
    )

    const config = new ConfigService(paths)
    await config.upsertFriend('Carol', 'CCC')

    const content = await fs.readFile(configPath, 'utf8')
    expect(content).toContain('add_friend "Carol" "CCC"\r\n\r\n')
    expect(content).not.toMatch(/[^\r]\n/)
    expect(content.endsWith('\r\n\r\n')).toBe(true)
  })

  it('首次启动填入配置身份，并只在 independent 模式导入一次关注列表', async () => {
    const paths = await createPaths()
    const configPath = paths.getCandidatesForDDNetConfig()[0]
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    const originalConfig = 'player_name "Alice"\r\nclan "AAA"\r\nadd_friend "Bob" "BBB"\r\n'
    await fs.writeFile(configPath, originalConfig, 'utf8')

    const settings = new SettingsService(paths)
    await settings.load()
    const config = new ConfigService(paths)
    const database = new AppDatabase(':memory:')
    const watchlist = new WatchlistService(database, settings, config)

    await bootstrapLocalData(settings, config, watchlist, database)

    expect(settings.get().identity).toEqual({
      playerName: 'Alice',
      clan: 'AAA',
      source: 'config'
    })
    expect(await watchlist.list()).toHaveLength(1)
    expect(await fs.readFile(configPath, 'utf8')).toBe(originalConfig)

    database.run('DELETE FROM watch_players')
    await bootstrapLocalData(settings, config, watchlist, database)
    expect(await watchlist.list()).toHaveLength(0)
    database.close()
  })
})

async function createPaths(): Promise<AppPaths> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ddnetx-settings-'))
  temporaryDirectories.push(directory)
  const home = path.join(directory, 'home')
  const configPath = path.join(home, 'AppData', 'Roaming', 'DDNet', 'settings_ddnet.cfg')
  return new AppPaths({
    rootDir: directory,
    userDataPath: path.join(directory, 'user-data'),
    homePath: home,
    configPath,
    platform: 'win32'
  })
}
