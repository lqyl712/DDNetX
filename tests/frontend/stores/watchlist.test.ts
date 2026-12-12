import type {
  AppSettings,
  BootstrapData,
  DdnetxApi,
  Result,
  ServerQueryResult,
  UpdateState,
  WatchPlayer
} from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useWatchlistStore } from '@/stores/watchlist'

const settings: AppSettings = {
  version: 1,
  locale: 'zh-CN',
  theme: 'dark',
  identity: {
    playerName: 'Tester',
    clan: 'QA',
    source: 'manual'
  },
  watchlistMode: 'config',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 600,
  rankRefreshSeconds: 600,
  presenceRefreshSeconds: 5,
  renameBlacklist: [{ name: 'Axiom', clan: '' }],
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
    quietHoursEnd: '08:00'
  },
  fullPlayerIndexEnabled: false,
  historyRetentionDays: 30,
  chatRetentionDays: 7,
  joinPreferred: 'auto',
  autoUpdateEnabled: true
}

const bootstrap: BootstrapData = {
  version: '0.1.0',
  platform: 'win32',
  settings,
  identityNeedsConfirmation: false,
  configPath: 'C:\\ddnet\\settings_ddnet.cfg',
  userDataPath: 'C:\\ddnetx',
  databaseReady: true
}

const updaterState: UpdateState = {
  status: 'idle',
  currentVersion: '0.1.0',
  installKind: 'nsis',
  latest: null,
  progress: 0,
  transferred: 0,
  total: 0,
  error: null,
  canAutoUpdate: true,
  skipped: false,
  checkedAt: null
}

const configPlayer: WatchPlayer = {
  id: 11,
  name: 'ConfigPlayer',
  clan: 'CFG',
  category: '配置',
  note: '',
  enabled: true,
  starred: false,
  starGroup: '',
  source: 'config',
  createdAt: '2026-10-08T00:00:00.000Z',
  updatedAt: '2026-10-08T00:00:00.000Z'
}

function ok<T>(data: T): Result<T> {
  return { ok: true, data }
}

function createApi(): DdnetxApi {
  return {
    app: {
      bootstrap: vi.fn(async (): Promise<Result<BootstrapData>> => ({ ok: true, data: bootstrap })),
      getVersion: vi.fn(async (): Promise<Result<string>> => ({ ok: true, data: '0.1.0' })),
      showNotification: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      minimize: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      maximize: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      close: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      openExternal: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      joinServer: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      setStartAtLogin: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      openUserData: vi.fn(async (): Promise<Result<string>> => ({ ok: true, data: '' }))
    },
    settings: {
      get: vi.fn(async (): Promise<Result<AppSettings>> => ({ ok: true, data: settings })),
      update: vi.fn(async (patch): Promise<Result<AppSettings>> => ({
        ok: true,
        data: { ...settings, ...patch }
      })),
      selectConfigPath: vi.fn(async (): Promise<Result<string | null>> => ({ ok: true, data: null })),
      getConfigSummary: vi.fn(async (): Promise<Result<{ found: boolean; path: string | null; playerName: string; clan: string; friends: Array<{ name: string; clan: string }> }>> => ({
        ok: true,
        data: { found: true, path: bootstrap.configPath, playerName: 'Tester', clan: 'QA', friends: [] }
      }))
    },
    watchlist: {
      list: vi.fn(async (): Promise<Result<WatchPlayer[]>> => ({ ok: true, data: [configPlayer] })),
      add: vi.fn(async (input): Promise<Result<WatchPlayer>> => ({
        ok: true,
        data: {
          ...configPlayer,
          id: 12,
          name: input.name,
          clan: input.clan ?? '',
          category: input.category ?? '',
          note: input.note ?? '',
          enabled: input.enabled ?? true,
          starred: input.starred ?? false,
          starGroup: input.starGroup ?? '',
          source: 'manual'
        }
      })),
      update: vi.fn(async (id, patch): Promise<Result<WatchPlayer>> => ({
        ok: true,
        data: { ...configPlayer, id, name: patch.name ?? configPlayer.name, clan: patch.clan ?? configPlayer.clan }
      })),
      remove: vi.fn(async (): Promise<Result<void>> => ({ ok: true, data: undefined })),
      importFromConfig: vi.fn(async (): Promise<Result<WatchPlayer[]>> => ({
        ok: true,
        data: [configPlayer]
      })),
      snapshotConfig: vi.fn(async (): Promise<Result<WatchPlayer[]>> => ({
        ok: true,
        data: [configPlayer, { ...configPlayer, id: 13, name: 'MissingPlayer' }]
      }))
    },
    data: {
      getServers: vi.fn(async (): Promise<Result<ServerQueryResult>> => ({
        ok: true,
        data: {
          servers: [],
          total: 0,
          updatedAt: new Date().toISOString(),
          source: 'cache',
          complete: true,
          // 空列表场景：本帧没有任何可信的 clients，与 servers: [] 的语义一致。
          reportedKeys: [],
          reportedCount: 0
        }
      })),
      getServer: vi.fn(async () => ok(null)),
      searchPlayers: vi.fn(async () => ok({ player: null, top10: [], source: 'cache' as const })),
      getPlayer: vi.fn(async () => {
        throw new Error('not used')
      }),
      getMaps: vi.fn(async () => ok({ maps: [], total: 0, updatedAt: '', source: 'cache' as const })),
      getMap: vi.fn(async () => {
        throw new Error('not used')
      }),
      getRanks: vi.fn(async () => ok({ entries: [], total: 0, updatedAt: '', source: 'cache' as const })),
      getLatest: vi.fn(async () => ok([])),
      getSkins: vi.fn(async () => ok([])),
      getPlayerPoints: vi.fn(async (names: string[]) =>
        ok(names.map((name) => ({ name, points: 0, rank: null, fetchedAt: '', source: 'cache' as const })))
      ),
      pingServers: vi.fn(async (addresses: string[]) =>
        ok(addresses.map((address) => ({ address, ping: null, outcome: 'timeout' as const })))
      )
    },
    updater: {
      getState: vi.fn(async () => ok(updaterState)),
      check: vi.fn(async () => ok(updaterState)),
      download: vi.fn(async () => ok(updaterState)),
      install: vi.fn(async () => ok(undefined)),
      skip: vi.fn(async () => ok(undefined)),
      clearSkip: vi.fn(async () => ok(updaterState))
    },
    presence: {
      snapshot: vi.fn(async () => ok({ watched: [], self: null, selfServer: null, updatedAt: '', source: 'cache' as const, complete: true })),
      refresh: vi.fn(async () => ok({ watched: [], self: null, selfServer: null, updatedAt: '', source: 'cache' as const, complete: true }))
    },
    history: {
      query: vi.fn(async () => ok({ events: [], total: 0 })),
      clear: vi.fn(async () => ok(undefined)),
      export: vi.fn(async () => ok('C:\\export.json'))
    },
    chat: {
      query: vi.fn(async () => ok({ messages: [], total: 0 })),
      clear: vi.fn(async () => ok(0)),
      stats: vi.fn(async () => ok({ total: 0, oldest: null, newest: null }))
    },
    gameLog: {
      status: vi.fn(async () =>
        ok({
          gameRunning: false,
          logFile: null,
          tailing: false,
          stats: { lines: 0, chats: 0, events: 0, unknown: 0, lastAt: null },
          lastError: null
        })
      )
    },
    diagnostics: {
      export: vi.fn(async () => ok({ path: '', bytes: 0, files: [] }))
    },
    notifications: {
      list: vi.fn(async () => ok([])),
      markAllRead: vi.fn(async () => ok(undefined))
    },
    playerIndex: {
      status: vi.fn(async () => ok({ enabled: true, ready: true, updatedAt: null })),
      sync: vi.fn(async () => ok(undefined)),
      clear: vi.fn(async () => ok(undefined))
    },
    events: {
      onSyncProgress: vi.fn(() => () => undefined),
      onPresenceChanged: vi.fn(() => () => undefined),
      onNotification: vi.fn(() => () => undefined),
      onDeepLink: vi.fn(() => () => undefined),
      onRefreshRequest: vi.fn(() => () => undefined),
      onUpdateState: vi.fn(() => () => undefined)
    }
  }
}

describe('watchlist store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.ddnetx = createApi()
    window.localStorage.clear()
  })

  it('loads players and detects config writeback conflicts', async () => {
    const app = useAppStore()
    const store = useWatchlistStore()

    await app.bootstrap()
    await store.fetchPlayers()
    await store.loadConfigSnapshot()

    expect(store.players).toHaveLength(1)
    expect(store.mode).toBe('config')
    expect(store.hasConflict).toBe(true)
  })

  it('adds, updates and removes a watched player', async () => {
    const store = useWatchlistStore()

    await store.addPlayer({ name: 'NewPlayer', clan: 'QA', enabled: true })
    expect(store.players[0]?.name).toBe('NewPlayer')

    await store.updatePlayer(12, { name: 'Renamed' })
    expect(store.players.find((player) => player.id === 12)?.name).toBe('Renamed')

    await store.removePlayer(12)
    expect(store.players.find((player) => player.id === 12)).toBeUndefined()
  })
})