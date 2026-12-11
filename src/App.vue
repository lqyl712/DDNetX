<template>
  <div id="app" data-testid="app-shell" class="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)]">
    <TitleBar />

    <div class="flex min-h-0 flex-1">
      <Sidebar />

      <section class="flex min-w-0 flex-1 flex-col">
        <header class="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-input)] px-4">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
              <span>DDNetX</span>
              <ChevronRight :size="11" />
              <span class="truncate">{{ routeTitle }}</span>
            </div>
            <h1 class="mt-0.5 truncate text-[15px] font-semibold tracking-[0]">{{ routeTitle }}</h1>
          </div>

          <div class="ml-auto flex items-center gap-2">
            <div
              v-if="!app.apiAvailable"
              class="hidden items-center gap-1.5 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-[10px] text-[var(--amber)] md:flex"
            >
              <WifiOff :size="12" />
              {{ t('state.cache') }}
            </div>
            <button type="button" class="toolbar-button" :disabled="refreshing" @click="refreshCurrent">
              <RefreshCw :size="13" :class="{ 'animate-spin': refreshing }" />
              <span class="hidden sm:inline">{{ t('app.refresh') }}</span>
            </button>
          </div>
        </header>

        <main data-testid="page-content" class="min-h-0 flex-1 overflow-hidden">
          <RouterView v-slot="{ Component }">
            <Transition name="fade" mode="out-in">
              <component :is="Component" :key="route.path" />
            </Transition>
          </RouterView>
        </main>
      </section>

      <div v-if="ui.contextPanelOpen" class="hidden min-h-0 xl:flex">
        <div
          data-testid="context-resize-handle"
          class="group flex w-2 shrink-0 cursor-col-resize items-center justify-center"
          role="separator"
          aria-orientation="vertical"
          @pointerdown="startContextResize"
        >
          <div class="h-16 w-px bg-[var(--border-subtle)] transition-colors group-hover:bg-[var(--accent)]" />
        </div>
        <ContextPanel />
      </div>
    </div>

    <StatusBar />
  </div>
</template>

<script setup lang="ts">
import { ChevronRight, RefreshCw, WifiOff } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getDdnetxApi } from '@/api/client'
import ContextPanel from '@/components/layout/ContextPanel.vue'
import Sidebar from '@/components/layout/Sidebar.vue'
import StatusBar from '@/components/layout/StatusBar.vue'
import TitleBar from '@/components/layout/TitleBar.vue'
import i18n from '@/i18n'
import { useAppStore } from '@/stores/app'
import { applyTheme, type ThemeSetting } from '@/utils/theme'
import { useDataStore } from '@/stores/data'
import { useHistoryStore } from '@/stores/history'
import { useUiStore } from '@/stores/ui'
import { useUpdaterStore } from '@/stores/updater'
import { useWatchlistStore } from '@/stores/watchlist'

const { t } = useI18n()
const app = useAppStore()
const data = useDataStore()
const history = useHistoryStore()
const watchlist = useWatchlistStore()
const ui = useUiStore()
const updater = useUpdaterStore()
const route = useRoute()
const router = useRouter()
const refreshing = ref(false)
let disposeEvents: (() => void) | null = null
let disposeTheme: (() => void) | null = null

function syncTheme(theme: ThemeSetting | undefined): void {
  disposeTheme?.()
  disposeTheme = applyTheme(theme ?? 'dark')
}

watch(
  () => app.settings?.theme,
  (theme) => syncTheme(theme)
)

watch(
  () => app.settings?.locale,
  (locale) => {
    if (locale) {
      i18n.global.locale.value = locale
    }
  }
)

watch(
  () => app.identityName,
  (name, previous) => {
    if (name === previous) {
      return
    }
    void data.loadIdentityProfile()
    if (previous) {
      void data.fetchPresence(true)
    }
  },
  { immediate: true }
)

let contextResizeStartX = 0
let contextResizeStartWidth = 0
let contextResizing = false

const routeTitle = computed(() => {
  const key = typeof route.meta.titleKey === 'string' ? route.meta.titleKey : 'app.name'
  return t(key)
})

/** 服务器页请求的全量上限，必须与 ServersPage 的 SERVER_LIST_LIMIT 一致。 */
const SERVER_LIST_LIMIT = 2000

async function refreshCurrent(): Promise<void> {
  refreshing.value = true
  try {
    switch (route.name) {
      case 'dashboard':
        await Promise.all([data.refreshOverview(true), data.loadIdentityProfile(true)])
        break
      case 'watchlist':
        await watchlist.fetchPlayers()
        break
      case 'online':
        // online 页展示玩家积分，积分缓存带 TTL，刷新时必须一并失效。
        data.resetPlayerPoints()
        await data.fetchPresence(true)
        break
      case 'servers':
        // 必须带上与服务器页一致的 limit，否则会把 2000 条缩回后端默认值。
        await data.fetchServers({ limit: SERVER_LIST_LIMIT }, true)
        break
      case 'maps':
        ui.requestPageRefresh('maps')
        break
      case 'rankings':
        ui.requestPageRefresh('rankings')
        break
      case 'history':
        await Promise.all([
          history.queryEvents({ limit: 500 }),
          history.fetchNotifications()
        ])
        break
      case 'player-detail':
      case 'map-detail':
        // 详情页有自己的一次性请求序号与缓存，刷新必须由页面自己执行，
        // 不能回退到「刷首页概览」——那不会更新当前页显示的数据。
        ui.requestPageRefresh('detail')
        break
      case 'settings':
        await app.loadConfigSummary()
        break
      default:
        await data.refreshOverview(true)
        break
    }
  } finally {
    refreshing.value = false
  }
}

function handleDeepLink(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'player') {
      const name = parsed.searchParams.get('name')
      if (name) {
        void router.push(`/players/${encodeURIComponent(name)}`)
      }
    } else if (parsed.hostname === 'map') {
      const name = parsed.searchParams.get('name')
      if (name) {
        void router.push(`/maps/${encodeURIComponent(name)}`)
      }
    }
  } catch {
    app.addLog('warning', i18n.global.t('log.deepLinkFailed', { url }))
  }
}

function startContextResize(event: PointerEvent): void {
  if (event.button !== 0) {
    return
  }
  event.preventDefault()
  contextResizing = true
  contextResizeStartX = event.clientX
  contextResizeStartWidth = ui.contextPanelWidth
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', handleContextResize)
  window.addEventListener('pointerup', stopContextResize)
}

function handleContextResize(event: PointerEvent): void {
  if (!contextResizing) {
    return
  }
  ui.setContextPanelWidth(contextResizeStartWidth + contextResizeStartX - event.clientX)
}

function stopContextResize(): void {
  contextResizing = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', handleContextResize)
  window.removeEventListener('pointerup', stopContextResize)
}

/**
 * 订阅主进程推送事件。
 *
 * 必须在 `app.bootstrap()` 之前完成：引导期间主进程就会推送同步进度、
 * 在线状态变化与通知，晚订阅会让这批事件整体丢失。订阅本身不依赖
 * bootstrap 的结果，因此可以安全地提前。
 */
function installEventBridges(): void {
  const api = getDdnetxApi()
  if (!api) {
    return
  }
  const disposers: Array<() => void> = [
    app.installEventBridge(),
    api.events.onPresenceChanged(data.applyPresenceSnapshot),
    api.events.onNotification(history.applyNotification),
    api.events.onDeepLink(handleDeepLink),
    updater.installEventBridge()
  ]
  if (typeof api.events.onRefreshRequest === 'function') {
    disposers.push(api.events.onRefreshRequest(() => {
      void refreshCurrent()
    }))
  }
  disposeEvents = () => {
    for (const dispose of disposers) {
      dispose()
    }
  }
}

onMounted(async () => {
  // 先订阅、后引导，避免丢掉引导期间推送的事件。
  installEventBridges()
  await app.bootstrap()
  syncTheme(app.settings?.theme)
  if (app.settings?.locale) {
    i18n.global.locale.value = app.settings.locale
  }
  await Promise.all([
    watchlist.fetchPlayers(),
    history.fetchNotifications(),
    data.refreshOverview()
  ])
  await app.loadConfigSummary()
})

onBeforeUnmount(() => {
  stopContextResize()
  disposeEvents?.()
  disposeTheme?.()
})
</script>
