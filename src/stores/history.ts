import type {
  HistoryEvent,
  HistoryQuery,
  NotificationRecord
} from '@shared/contracts'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import i18n from '@/i18n'
import { useAppStore, type LoadStatus } from '@/stores/app'
import { readCache, writeCache } from '@/utils/cache'
import { isHistoryEventList, isNotificationRecordList } from '@/utils/cache-guards'

export const useHistoryStore = defineStore('history', () => {
  const app = useAppStore()
  const cachedEvents = readCache<HistoryEvent[]>('history', isHistoryEventList)
  const cachedNotifications = readCache<NotificationRecord[]>('notifications', isNotificationRecordList)

  const events = ref<HistoryEvent[]>(cachedEvents ?? [])
  const total = ref(cachedEvents?.length ?? 0)
  const notifications = ref<NotificationRecord[]>(cachedNotifications ?? [])
  const lastExportPath = ref('')

  // 两个资源各自持有 loading/error：`queryEvents` 与 `fetchNotifications`
  // 曾经共用一个 status，谁后返回谁覆盖，导致「加载历史」把通知面板也标成
  // loading/error（反之亦然）。
  const eventsStatus = ref<LoadStatus>(cachedEvents ? 'offline' : 'idle')
  const eventsError = ref('')
  const notificationsStatus = ref<LoadStatus>(cachedNotifications ? 'offline' : 'idle')
  const notificationsError = ref('')

  /**
   * 兼容旧组件：`status` / `error` 继续可读，但取两个资源里「更需要注意」的那个，
   * 不再是单一共享状态。新代码应直接使用 `eventsStatus` / `notificationsStatus`。
   */
  const status = computed<LoadStatus>(() => {
    const candidates = [eventsStatus.value, notificationsStatus.value]
    if (candidates.includes('error')) {
      return 'error'
    }
    if (candidates.includes('loading')) {
      return 'loading'
    }
    if (candidates.includes('offline')) {
      return 'offline'
    }
    return candidates.includes('ready') ? 'ready' : 'idle'
  })
  const error = computed(() => eventsError.value || notificationsError.value)

  async function queryEvents(query: HistoryQuery = {}): Promise<void> {
    eventsStatus.value = 'loading'
    eventsError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      eventsStatus.value = events.value.length > 0 ? 'offline' : 'error'
      eventsError.value = i18n.global.t('state.bridgeNotReady')
      return
    }
    try {
      const result = await unwrapResult(api.history.query(query))
      events.value = result.events
      total.value = result.total
      eventsStatus.value = 'ready'
      writeCache('history', result.events)
    } catch (cause) {
      eventsError.value = getErrorMessage(cause)
      eventsStatus.value = events.value.length > 0 ? 'offline' : 'error'
    }
  }

  async function fetchNotifications(limit = 100): Promise<void> {
    notificationsStatus.value = 'loading'
    notificationsError.value = ''
    const api = getDdnetxApi()
    if (!api) {
      notificationsStatus.value = notifications.value.length > 0 ? 'offline' : 'error'
      notificationsError.value = i18n.global.t('state.bridgeNotReady')
      return
    }
    try {
      const result = await unwrapResult(api.notifications.list(limit))
      notifications.value = result
      notificationsStatus.value = 'ready'
      writeCache('notifications', result)
    } catch (cause) {
      notificationsError.value = getErrorMessage(cause)
      notificationsStatus.value = notifications.value.length > 0 ? 'offline' : 'error'
    }
  }

  function applyNotification(notification: NotificationRecord): void {
    notifications.value = [
      notification,
      ...notifications.value.filter((item) => item.id !== notification.id)
    ].slice(0, 200)
    notificationsStatus.value = 'ready'
    notificationsError.value = ''
    writeCache('notifications', notifications.value)
  }

  async function clearHistory(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      eventsError.value = i18n.global.t('state.bridgeRequired')
      eventsStatus.value = 'error'
      return
    }
    try {
      await unwrapResult(api.history.clear())
      events.value = []
      total.value = 0
      eventsStatus.value = 'ready'
      writeCache('history', events.value)
      app.addLog('warning', i18n.global.t('log.historyCleared'))
    } catch (cause) {
      eventsError.value = getErrorMessage(cause)
      eventsStatus.value = events.value.length > 0 ? 'offline' : 'error'
    }
  }

  async function exportHistory(format: 'json' | 'csv'): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      eventsError.value = i18n.global.t('state.bridgeRequired')
      return
    }
    try {
      lastExportPath.value = await unwrapResult(api.history.export(format))
      app.addLog('info', i18n.global.t('log.historyExported', { path: lastExportPath.value }))
    } catch (cause) {
      eventsError.value = getErrorMessage(cause)
    }
  }

  return {
    events,
    total,
    notifications,
    status,
    error,
    eventsStatus,
    eventsError,
    notificationsStatus,
    notificationsError,
    lastExportPath,
    queryEvents,
    fetchNotifications,
    applyNotification,
    clearHistory,
    exportHistory
  }
})
