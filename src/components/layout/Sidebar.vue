<template>
  <aside
    data-testid="sidebar"
    class="flex shrink-0 flex-col overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] transition-[width] duration-150"
    :style="{ width: ui.sidebarCollapsed ? 'var(--sidebar-collapsed-width)' : 'var(--sidebar-width)' }"
  >
    <div class="flex h-11 shrink-0 items-center border-b border-[var(--border-subtle)] px-3">
      <button
        type="button"
        class="titlebar-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        :title="ui.sidebarCollapsed ? t('nav.expand') : t('nav.collapse')"
        @click="ui.toggleSidebar"
      >
        <PanelLeftOpen v-if="ui.sidebarCollapsed" :size="16" />
        <PanelLeftClose v-else :size="16" />
      </button>
      <Transition name="fade">
        <div v-if="!ui.sidebarCollapsed" class="ml-2 flex min-w-0 items-center gap-2">
          <img :src="logoUrl" alt="DDNetX" class="h-4 w-4 shrink-0 rounded object-contain" />
          <div class="min-w-0">
            <div class="truncate text-[12px] font-semibold text-[var(--text-primary)]">DDNetX</div>
            <div class="truncate text-[10px] text-[var(--text-muted)]">{{ t('app.subtitle') }}</div>
          </div>
        </div>
      </Transition>
    </div>

    <nav class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <section v-for="group in groups" :key="group.label" class="mb-3">
        <div
          v-if="!ui.sidebarCollapsed"
          class="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
        >
          {{ group.label }}
        </div>
        <RouterLink
          v-for="item in group.items"
          :key="item.route"
          v-slot="{ href, navigate, isActive }"
          :to="item.route"
          custom
        >
          <a
            :href="href"
            :data-testid="item.testId"
            class="mb-0.5 flex h-8 items-center rounded-md text-[12px] transition-colors"
            :class="[
              isActive
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              ui.sidebarCollapsed ? 'justify-center px-0' : 'gap-2 px-2'
            ]"
            :title="ui.sidebarCollapsed ? item.label : undefined"
            @click="navigate"
          >
            <component :is="item.icon" :size="15" :stroke-width="1.9" class="shrink-0" />
            <span v-if="!ui.sidebarCollapsed" class="truncate">{{ item.label }}</span>
            <span
              v-if="!ui.sidebarCollapsed && item.badge"
              class="ml-auto rounded bg-[var(--cyan-soft)] px-1.5 py-0.5 text-[10px] text-[var(--cyan)]"
            >
              {{ item.badge }}
            </span>
          </a>
        </RouterLink>
      </section>
    </nav>

    <div class="shrink-0 border-t border-[var(--border-subtle)] p-2">
      <div
        class="flex h-8 items-center rounded-md bg-[var(--bg-inset)] text-[11px] text-[var(--text-muted)]"
        :class="ui.sidebarCollapsed ? 'justify-center' : 'gap-2 px-2'"
      >
        <CircleDot :size="13" :class="app.apiAvailable ? 'text-[var(--success)]' : 'text-[var(--amber)]'" />
        <span v-if="!ui.sidebarCollapsed" class="truncate">
          {{ app.apiAvailable ? t('status.ready') : t('status.degraded') }}
        </span>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import {
  Activity,
  BarChart3,
  CircleDot,
  Clock3,
  LayoutDashboard,
  Map,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Settings,
  Star
} from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import logoUrl from '@/assets/logo.png'
import { useAppStore } from '@/stores/app'
import { useUiStore } from '@/stores/ui'
import { useWatchlistStore } from '@/stores/watchlist'

const { t } = useI18n()
const app = useAppStore()
const ui = useUiStore()
const watchlist = useWatchlistStore()

const groups = computed(() => [
  {
    label: t('nav.overview'),
    items: [
      { route: '/history', label: t('nav.history'), icon: Clock3, testId: 'nav-history' },
      {
        route: '/dashboard',
        label: t('nav.overviewPage'),
        icon: LayoutDashboard,
        testId: 'nav-dashboard'
      },
      {
        route: '/watchlist',
        label: t('nav.watchlist'),
        icon: Star,
        testId: 'nav-watchlist',
        badge: watchlist.enabledCount || undefined
      },
      { route: '/online', label: t('nav.online'), icon: Activity, testId: 'nav-online' }
    ]
  },
  {
    label: t('nav.data'),
    items: [
      { route: '/servers', label: t('nav.servers'), icon: Server, testId: 'nav-servers' },
      { route: '/maps', label: t('nav.maps'), icon: Map, testId: 'nav-maps' },
      { route: '/rankings', label: t('nav.rankings'), icon: BarChart3, testId: 'nav-rankings' }
    ]
  },
  {
    label: t('nav.system'),
    items: [
      { route: '/settings', label: t('nav.settings'), icon: Settings, testId: 'nav-settings' }
    ]
  }
])
</script>
