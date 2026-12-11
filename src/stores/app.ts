import type {
  AppSettings,
  BootstrapData,
  ConfigSummary,
  SyncProgress
} from '@shared/contracts'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getDdnetxApi, getErrorMessage, isDdnetxAvailable, unwrapResult } from '@/api/client'
import i18n from '@/i18n'
import { clearCacheNamespace, readCache, writeCache } from '@/utils/cache'
import { isAppSettings, isBootstrapData } from '@/utils/cache-guards'

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error' | 'offline'

export interface ActivityLogEntry {
  id: number
  level: 'info' | 'warning' | 'error'
  message: string
  createdAt: string
}

const emptySyncState: Record<SyncProgress['task'], SyncProgress | null> = {
  servers: null,
  maps: null,
  ranks: null,
  'player-index': null,
  player: null,
  presence: null
}

export const useAppStore = defineStore('app', () => {
  const bootstrapData = ref<BootstrapData | null>(readCache<BootstrapData>('bootstrap', isBootstrapData))
  const settings = ref<AppSettings | null>(readCache<AppSettings>('settings', isAppSettings))
  const configSummary = ref<ConfigSummary | null>(null)
  const status = ref<LoadStatus>(bootstrapData.value ? 'offline' : 'idle')
  const error = ref('')
  const syncState = ref<Record<SyncProgress['task'], SyncProgress | null>>({ ...emptySyncState })
  const activityLog = ref<ActivityLogEntry[]>([])
  let logId = 0

  const apiAvailable = computed(() => isDdnetxAvailable())
  const identityName = computed(() => settings.value?.identity.playerName ?? '')
  const identityClan = computed(() => settings.value?.identity.clan ?? '')
  const dataSource = computed(() => settings.value?.dataSourceMode ?? 'auto')
  const databaseReady = computed(() => bootstrapData.value?.databaseReady ?? false)

  function addLog(level: ActivityLogEntry['level'], message: string): void {
    const entry: ActivityLogEntry = {
      id: ++logId,
      level,
      message,
      createdAt: new Date().toISOString()
    }
    activityLog.value = [entry, ...activityLog.value].slice(0, 200)
  }

  async function bootstrap(): Promise<void> {
    status.value = 'loading'
    error.value = ''
    const api = getDdnetxApi()
    if (!api) {
      status.value = bootstrapData.value ? 'offline' : 'error'
      error.value = i18n.global.t('state.bridgeLocalCache')
      addLog('warning', error.value)
      return
    }

    try {
      const data = await unwrapResult(api.app.bootstrap())
      bootstrapData.value = data
      settings.value = data.settings
      writeCache('bootstrap', data)
      writeCache('settings', data.settings)
      status.value = 'ready'
      addLog('info', i18n.global.t('log.bootstrapDone'))
    } catch (cause) {
      error.value = getErrorMessage(cause)
      status.value = bootstrapData.value ? 'offline' : 'error'
      addLog('error', error.value)
    }
  }

  async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings | null> {
    const api = getDdnetxApi()
    if (!api) {
      if (settings.value) {
        settings.value = { ...settings.value, ...patch }
        writeCache('settings', settings.value)
      }
      error.value = i18n.global.t('state.bridgeStaged')
      addLog('warning', error.value)
      return settings.value
    }

    try {
      const next = await unwrapResult(api.settings.update(patch))
      settings.value = next
      writeCache('settings', next)
      error.value = ''
      addLog('info', i18n.global.t('log.settingsSaved'))
      return next
    } catch (cause) {
      error.value = getErrorMessage(cause)
      addLog('error', error.value)
      return null
    }
  }

  async function loadConfigSummary(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    try {
      configSummary.value = await unwrapResult(api.settings.getConfigSummary())
    } catch (cause) {
      addLog('warning', getErrorMessage(cause))
    }
  }

  async function selectConfigPath(): Promise<string | null> {
    const api = getDdnetxApi()
    if (!api) {
      return null
    }
    try {
      const path = await unwrapResult(api.settings.selectConfigPath())
      if (path) {
        await loadConfigSummary()
      }
      return path
    } catch (cause) {
      addLog('error', getErrorMessage(cause))
      return null
    }
  }

  async function setStartAtLogin(enabled: boolean): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      await updateSettings({ startAtLogin: enabled })
      return
    }
    try {
      await unwrapResult(api.app.setStartAtLogin(enabled))
      await updateSettings({ startAtLogin: enabled })
    } catch (cause) {
      addLog('error', getErrorMessage(cause))
    }
  }

  async function openUserData(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    try {
      const message = await unwrapResult(api.app.openUserData())
      if (message) {
        error.value = message
        addLog('error', message)
      }
    } catch (cause) {
      error.value = getErrorMessage(cause)
      addLog('error', error.value)
    }
  }

  async function syncPlayerIndex(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    await unwrapResult(api.playerIndex.sync())
    addLog('info', i18n.global.t('log.indexSyncStarted'))
  }

  async function clearPlayerIndex(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    await unwrapResult(api.playerIndex.clear())
    addLog('warning', i18n.global.t('log.indexCleared'))
  }

  function clearFrontendCache(): void {
    clearCacheNamespace()
    addLog('warning', i18n.global.t('log.frontendCacheCleared'))
  }

  function applySyncProgress(progress: SyncProgress): void {
    syncState.value = {
      ...syncState.value,
      [progress.task]: progress
    }
    if (progress.state === 'error') {
      addLog('error', `${progress.task}: ${progress.message}`)
    }
  }

  function installEventBridge(): () => void {
    const api = getDdnetxApi()
    if (!api) {
      return () => undefined
    }

    const disposers = [api.events.onSyncProgress(applySyncProgress)]

    return () => {
      for (const dispose of disposers) {
        dispose()
      }
    }
  }

  return {
    bootstrapData,
    settings,
    configSummary,
    status,
    error,
    syncState,
    activityLog,
    apiAvailable,
    identityName,
    identityClan,
    dataSource,
    databaseReady,
    bootstrap,
    updateSettings,
    loadConfigSummary,
    selectConfigPath,
    setStartAtLogin,
    openUserData,
    syncPlayerIndex,
    clearPlayerIndex,
    clearFrontendCache,
    applySyncProgress,
    installEventBridge,
    addLog
  }
})
