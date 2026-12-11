import type { UpdateState } from '@shared/contracts'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import i18n from '@/i18n'

const initialState: UpdateState = {
  status: 'idle',
  currentVersion: '',
  installKind: 'unsupported',
  latest: null,
  progress: 0,
  transferred: 0,
  total: 0,
  error: null,
  canAutoUpdate: false,
  skipped: false,
  checkedAt: null
}

export const useUpdaterStore = defineStore('updater', () => {
  const state = ref<UpdateState>({ ...initialState })
  const busy = ref(false)

  const checking = computed(() => state.value.status === 'checking')
  const downloading = computed(() => state.value.status === 'downloading')
  const installing = computed(() => state.value.status === 'installing')
  const hasUpdate = computed(
    () => state.value.status === 'available' || state.value.status === 'ready'
  )
  const latestVersion = computed(() => state.value.latest?.version ?? '')
  const notes = computed(() => state.value.latest?.notes ?? '')
  const releaseUrl = computed(() => state.value.latest?.releaseUrl ?? '')

  function apply(next: UpdateState): void {
    state.value = next
  }

  async function refresh(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    try {
      apply(await unwrapResult(api.updater.getState()))
    } catch {
      // 状态读取失败时保持本地快照。
    }
  }

  async function check(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    busy.value = true
    try {
      apply(await unwrapResult(api.updater.check()))
    } catch (cause) {
      state.value = { ...state.value, status: 'error', error: getErrorMessage(cause) }
      throw cause
    } finally {
      busy.value = false
    }
  }

  async function download(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    try {
      apply(await unwrapResult(api.updater.download()))
    } catch (cause) {
      state.value = { ...state.value, status: 'error', error: getErrorMessage(cause) }
      throw cause
    }
  }

  async function install(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      throw new Error(i18n.global.t('state.bridgeRequired'))
    }
    await unwrapResult(api.updater.install())
  }

  async function skip(): Promise<void> {
    const api = getDdnetxApi()
    if (!api || !state.value.latest) {
      return
    }
    await unwrapResult(api.updater.skip(state.value.latest.version))
    state.value = { ...state.value, skipped: true, status: 'not-available' }
  }

  async function clearSkip(): Promise<void> {
    const api = getDdnetxApi()
    if (!api) {
      return
    }
    try {
      apply(await unwrapResult(api.updater.clearSkip()))
    } catch {
      // 忽略：下次检查会自行刷新。
    }
  }

  /**
   * 事件桥的引用计数。
   *
   * 顶栏 App.vue 与设置页 AboutTab 都会安装同一个桥；若各自无条件
   * `onUpdateState(apply)`，同一个状态推送会被应用两次（且重复触发 refresh）。
   * 这里做成幂等 + 引用计数：底层监听只安装一次，最后一个持有者解除时才真正
   * 拆除——否则 AboutTab 卸载会把顶栏仍在使用的桥一起拆掉。
   */
  let bridgeRefCount = 0
  let bridgeTeardown: (() => void) | null = null

  function installEventBridge(): () => void {
    const api = getDdnetxApi()
    if (!api) {
      return () => undefined
    }
    if (bridgeRefCount === 0) {
      void refresh()
      bridgeTeardown = api.events.onUpdateState(apply)
    }
    bridgeRefCount += 1

    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      bridgeRefCount = Math.max(0, bridgeRefCount - 1)
      if (bridgeRefCount === 0) {
        bridgeTeardown?.()
        bridgeTeardown = null
      }
    }
  }

  return {
    state,
    busy,
    checking,
    downloading,
    installing,
    hasUpdate,
    latestVersion,
    notes,
    releaseUrl,
    apply,
    refresh,
    check,
    download,
    install,
    skip,
    clearSkip,
    installEventBridge
  }
})
