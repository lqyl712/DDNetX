import type { WatchPlayer, WatchPlayerInput, WatchlistMode } from '@shared/contracts'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import i18n from '@/i18n'
import { useAppStore, type LoadStatus } from '@/stores/app'
import { readCache, writeCache } from '@/utils/cache'
import { isWatchPlayerList } from '@/utils/cache-guards'

export const useWatchlistStore = defineStore('watchlist', () => {
  const app = useAppStore()
  const cached = readCache<WatchPlayer[]>('watchlist', isWatchPlayerList)
  const players = ref<WatchPlayer[]>(cached ?? [])
  const configPlayers = ref<WatchPlayer[]>([])
  const status = ref<LoadStatus>(cached ? 'offline' : 'idle')
  const error = ref('')
  const mutationPending = ref(false)

  const mode = computed<WatchlistMode>(() => app.settings?.watchlistMode ?? 'independent')
  const enabledCount = computed(() => players.value.filter((player) => player.enabled).length)
  const categories = computed(() => {
    return Array.from(new Set(players.value.map((player) => player.category).filter(Boolean))).sort()
  })
  const hasConflict = computed(() => {
    if (mode.value !== 'config' || configPlayers.value.length === 0) {
      return false
    }
    const currentNames = new Set(players.value.map((player) => player.name.toLowerCase()))
    return configPlayers.value.some((player) => !currentNames.has(player.name.toLowerCase()))
  })

  async function fetchPlayers(): Promise<void> {
    status.value = 'loading'
    error.value = ''
    const api = getDdnetxApi()
    if (!api) {
      status.value = players.value.length > 0 ? 'offline' : 'error'
      error.value = i18n.global.t('state.bridgeNotReady')
      return
    }
    try {
      const result = await unwrapResult(api.watchlist.list())
      players.value = result
      status.value = 'ready'
      writeCache('watchlist', result)
    } catch (cause) {
      error.value = getErrorMessage(cause)
      status.value = players.value.length > 0 ? 'offline' : 'error'
    }
  }

  async function addPlayer(input: WatchPlayerInput): Promise<boolean> {
    const api = getDdnetxApi()
    if (!api) {
      error.value = i18n.global.t('state.bridgeRequired')
      return false
    }
    mutationPending.value = true
    try {
      const player = await unwrapResult(api.watchlist.add(input))
      players.value = [...players.value, player]
      writeCache('watchlist', players.value)
      error.value = ''
      app.addLog('info', i18n.global.t('log.watchAdded', { name: player.name }))
      return true
    } catch (cause) {
      error.value = getErrorMessage(cause)
      return false
    } finally {
      mutationPending.value = false
    }
  }

  async function updatePlayer(id: number, patch: Partial<WatchPlayerInput>): Promise<boolean> {
    const api = getDdnetxApi()
    if (!api) {
      error.value = i18n.global.t('state.bridgeRequired')
      return false
    }
    mutationPending.value = true
    try {
      const player = await unwrapResult(api.watchlist.update(id, patch))
      players.value = players.value.map((item) => (item.id === id ? player : item))
      writeCache('watchlist', players.value)
      error.value = ''
      return true
    } catch (cause) {
      error.value = getErrorMessage(cause)
      return false
    } finally {
      mutationPending.value = false
    }
  }

  async function removePlayer(id: number): Promise<boolean> {
    const api = getDdnetxApi()
    if (!api) {
      error.value = i18n.global.t('state.bridgeRequired')
      return false
    }
    mutationPending.value = true
    try {
      await unwrapResult(api.watchlist.remove(id))
      players.value = players.value.filter((item) => item.id !== id)
      writeCache('watchlist', players.value)
      error.value = ''
      return true
    } catch (cause) {
      error.value = getErrorMessage(cause)
      return false
    } finally {
      mutationPending.value = false
    }
  }

  async function importFromConfig(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      error.value = i18n.global.t('state.bridgeRequired')
      return
    }
    mutationPending.value = true
    try {
      const result = await unwrapResult(api.watchlist.importFromConfig())
      players.value = result
      status.value = 'ready'
      error.value = ''
      writeCache('watchlist', result)
      app.addLog('info', i18n.global.t('log.watchImported', { n: result.length }))
    } catch (cause) {
      error.value = getErrorMessage(cause)
    } finally {
      mutationPending.value = false
    }
  }

  async function loadConfigSnapshot(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      error.value = i18n.global.t('state.bridgeRequired')
      return
    }
    try {
      configPlayers.value = await unwrapResult(api.watchlist.snapshotConfig())
      error.value = ''
    } catch (cause) {
      error.value = getErrorMessage(cause)
    }
  }

  async function setMode(nextMode: WatchlistMode): Promise<void> {
    const updated = await app.updateSettings({ watchlistMode: nextMode })
    if (updated) {
      if (nextMode === 'config') {
        await loadConfigSnapshot()
      }
      app.addLog(
        'info',
        i18n.global.t(nextMode === 'config' ? 'log.watchModeConfig' : 'log.watchModeIndependent')
      )
    }
  }

  return {
    players,
    configPlayers,
    status,
    error,
    mutationPending,
    mode,
    enabledCount,
    categories,
    hasConflict,
    fetchPlayers,
    addPlayer,
    updatePlayer,
    removePlayer,
    importFromConfig,
    loadConfigSnapshot,
    setMode
  }
})
