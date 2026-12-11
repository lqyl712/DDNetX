import type { ConfigService } from './Config'
import type { AppDatabase } from './Database'
import type { SettingsService } from './Settings'
import type { WatchlistService } from './Watchlist'

const CONFIG_IMPORTED_KEY = 'config_watchlist_imported'

export async function bootstrapLocalData(
  settings: SettingsService,
  config: ConfigService,
  watchlist: WatchlistService,
  database: AppDatabase
): Promise<void> {
  const summary = await config.getSummary()
  if (!summary.found) {
    return
  }

  let currentSettings = settings.get()
  if (!currentSettings.identity.playerName.trim()) {
    currentSettings = await settings.update({
      identity: {
        playerName: summary.playerName,
        clan: summary.clan,
        source: 'config'
      }
    })
  }

  if (currentSettings.watchlistMode !== 'independent') {
    return
  }

  const imported = database.get<{ value: string }>(
    'SELECT value FROM app_meta WHERE key = ?',
    CONFIG_IMPORTED_KEY
  )
  if (imported?.value === '1') {
    return
  }

  const count = Number(
    database.get<{ count: number }>('SELECT COUNT(*) AS count FROM watch_players')?.count ?? 0
  )

  if (count === 0 && summary.friends.length > 0) {
    await watchlist.importFromConfig()
  }

  setMeta(database, CONFIG_IMPORTED_KEY, '1')
}

function setMeta(database: AppDatabase, key: string, value: string): void {
  database.run(
    `INSERT INTO app_meta(key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    value,
    new Date().toISOString()
  )
}
