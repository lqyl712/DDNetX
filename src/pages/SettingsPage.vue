<template>
  <div data-testid="page-settings" class="h-full p-4">
    <PageState
      :loading="app.status === 'loading' && !app.settings"
      :error="app.status === 'error' && !app.settings ? app.error : ''"
      :has-data="Boolean(app.settings)"
      :retry="app.bootstrap"
    >
      <div class="flex h-full min-h-0 flex-col gap-3">
        <div
          v-if="app.status === 'offline'"
          class="flex shrink-0 items-center gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-[11px] text-[var(--amber)]"
        >
          <TriangleAlert :size="14" />
          {{ t('state.cache') }}
        </div>

        <div class="flex min-h-0 flex-1 gap-3">
          <nav class="panel flex w-44 shrink-0 flex-col gap-1 overflow-y-auto p-2">
            <button
              v-for="tab in tabs"
              :key="tab.id"
              type="button"
              class="flex items-center gap-2 rounded-md px-3 py-2 text-left text-[11px] transition-colors"
              :class="
                activeTab === tab.id
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              "
              @click="selectTab(tab.id)"
            >
              <component :is="tab.icon" :size="14" class="shrink-0" />
              {{ t(tab.labelKey) }}
            </button>
          </nav>

          <div class="min-h-0 flex-1 overflow-y-auto">
            <GeneralTab v-if="activeTab === 'general'" />
            <AppearanceTab v-else-if="activeTab === 'appearance'" />
            <GameTab v-else-if="activeTab === 'game'" />
            <DataTab v-else-if="activeTab === 'data'" />
            <NotificationsTab v-else-if="activeTab === 'notifications'" />
            <StorageTab v-else-if="activeTab === 'storage'" />
            <AboutTab v-else-if="activeTab === 'about'" />

            <div class="sticky bottom-0 mt-3 flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/95 py-3 backdrop-blur">
              <button type="button" class="toolbar-button" @click="resetFromStore">{{ t('app.reset') }}</button>
              <button type="button" class="toolbar-button toolbar-button-primary" :disabled="saving" @click="save">
                <Save :size="13" />
                {{ saving ? t('status.syncing') : t('app.save') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </PageState>
  </div>
</template>

<script setup lang="ts">
import type { AppSettings } from '@shared/contracts'
import {
  Bell,
  Database,
  Gamepad2,
  HardDrive,
  Info,
  Palette,
  Save,
  Settings2,
  TriangleAlert
} from 'lucide-vue-next'
import { onMounted, provide, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import PageState from '@/components/common/PageState.vue'
import AboutTab from '@/components/settings/AboutTab.vue'
import AppearanceTab from '@/components/settings/AppearanceTab.vue'
import DataTab from '@/components/settings/DataTab.vue'
import GameTab from '@/components/settings/GameTab.vue'
import GeneralTab from '@/components/settings/GeneralTab.vue'
import NotificationsTab from '@/components/settings/NotificationsTab.vue'
import StorageTab from '@/components/settings/StorageTab.vue'
import { SETTINGS_FORM_KEY, type SettingsForm } from '@/components/settings/types'
import { useAppStore } from '@/stores/app'
import { useWatchlistStore } from '@/stores/watchlist'

const TAB_IDS = ['general', 'appearance', 'game', 'data', 'notifications', 'storage', 'about'] as const
type SettingsTab = (typeof TAB_IDS)[number]

const tabs = [
  { id: 'general', icon: Settings2, labelKey: 'settings.tabs.general' },
  { id: 'appearance', icon: Palette, labelKey: 'settings.tabs.appearance' },
  { id: 'game', icon: Gamepad2, labelKey: 'settings.tabs.game' },
  { id: 'data', icon: Database, labelKey: 'settings.tabs.data' },
  { id: 'notifications', icon: Bell, labelKey: 'settings.tabs.notifications' },
  { id: 'storage', icon: HardDrive, labelKey: 'settings.tabs.storage' },
  { id: 'about', icon: Info, labelKey: 'settings.tabs.about' }
] as const

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const app = useAppStore()
const watchlist = useWatchlistStore()
const saving = ref(false)
const activeTab = ref<SettingsTab>('general')
const form = reactive<SettingsForm>({
  version: 1,
  locale: 'zh-CN',
  theme: 'dark',
  identity: { playerName: '', clan: '', source: 'manual' },
  watchlistMode: 'independent',
  dataSourceMode: 'auto',
  serverRefreshSeconds: 60,
  playerRefreshSeconds: 300,
  mapRefreshSeconds: 3600,
  rankRefreshSeconds: 1800,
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
    quietHoursEnd: '07:00'
  },
  fullPlayerIndexEnabled: false,
  historyRetentionDays: 90,
  chatRetentionDays: 7,
  joinPreferred: 'auto',
  autoUpdateEnabled: true
})

provide(SETTINGS_FORM_KEY, form)

function isSettingsTab(value: unknown): value is SettingsTab {
  return typeof value === 'string' && (TAB_IDS as readonly string[]).includes(value)
}

function syncTabFromRoute(): void {
  const value = route.query.tab
  if (isSettingsTab(value)) {
    activeTab.value = value
    return
  }
  activeTab.value = 'general'
  if (typeof value === 'string' && value !== 'general') {
    void router.replace({ query: { ...route.query, tab: 'general' } })
  }
}

function selectTab(tab: SettingsTab): void {
  activeTab.value = tab
  if (route.query.tab !== tab) {
    void router.replace({ query: { ...route.query, tab } })
  }
}

function resetFromStore(): void {
  if (!app.settings) {
    return
  }
  Object.assign(form, {
    ...app.settings,
    identity: { ...app.settings.identity },
    notifications: { ...app.settings.notifications },
    renameBlacklist: app.settings.renameBlacklist.map((entry) => ({ ...entry }))
  })
}

async function save(): Promise<void> {
  saving.value = true
  const previousStartAtLogin = app.settings?.startAtLogin ?? false
  const previousWatchlistMode = app.settings?.watchlistMode ?? 'independent'
  const patch: Partial<AppSettings> = {
    theme: form.theme,
    locale: form.locale,
    joinPreferred: form.joinPreferred,
    dataSourceMode: form.dataSourceMode,
    serverRefreshSeconds: form.serverRefreshSeconds,
    playerRefreshSeconds: form.playerRefreshSeconds,
    mapRefreshSeconds: form.mapRefreshSeconds,
    rankRefreshSeconds: form.rankRefreshSeconds,
    presenceRefreshSeconds: form.presenceRefreshSeconds,
    renameBlacklist: form.renameBlacklist.map((entry) => ({ ...entry })),
    minimizeToTray: form.minimizeToTray,
    startAtLogin: form.startAtLogin,
    notifications: { ...form.notifications },
    fullPlayerIndexEnabled: form.fullPlayerIndexEnabled,
    historyRetentionDays: form.historyRetentionDays,
    chatRetentionDays: form.chatRetentionDays
  }
  // 关注模式必须走 watchlist.setMode()：它才会在切到 config 时拉取配置快照，
  // 否则 configPlayers 永远为空、hasConflict 恒为 false。直接在 patch 里写
  // watchlistMode 会绕过这段逻辑。
  if (form.watchlistMode !== previousWatchlistMode) {
    await watchlist.setMode(form.watchlistMode)
  }
  const updated = await app.updateSettings(patch)
  if (updated && updated.startAtLogin !== previousStartAtLogin) {
    await app.setStartAtLogin(updated.startAtLogin)
  }
  saving.value = false
}

watch(() => app.settings, resetFromStore)
watch(() => route.query.tab, syncTabFromRoute)
onMounted(() => {
  resetFromStore()
  syncTabFromRoute()
  void app.loadConfigSummary()
})
</script>
