<template>
  <aside
    data-testid="context-panel"
    class="flex h-full shrink-0 flex-col overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-panel)]"
    :style="{ width: `${ui.contextPanelWidth}px` }"
  >
    <div class="flex h-10 shrink-0 items-center border-b border-[var(--border-subtle)] px-3">
      <div class="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
        {{ t('nav.context') }}
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="border-b border-[var(--border-subtle)] p-3">
        <div class="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">{{ t('context.identity') }}</div>
        <div class="flex items-center gap-2">
          <div class="flex h-9 w-9 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[13px] font-semibold text-[var(--accent-text)]">
            {{ identityInitial }}
          </div>
          <div class="min-w-0">
            <div class="truncate text-[13px] font-medium">{{ app.identityName || t('dashboard.noIdentity') }}</div>
            <div class="truncate text-[11px] text-[var(--text-muted)]">
              {{ app.identityClan || t('settings.clan') }}
            </div>
          </div>
        </div>
      </section>

      <section class="border-b border-[var(--border-subtle)] p-3">
        <div class="mb-2 flex items-center justify-between">
          <div class="text-[11px] font-semibold text-[var(--text-secondary)]">{{ t('context.presence') }}</div>
          <span class="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
            {{ data.onlineWatched.length }}
          </span>
        </div>
        <div v-if="data.onlineWatched.length === 0" class="py-3 text-center text-[11px] text-[var(--text-muted)]">
          {{ t('context.noPresence') }}
        </div>
        <div v-else class="space-y-2">
          <div
            v-for="group in serverGroups"
            :key="group.key"
            class="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-soft)] p-2"
          >
            <div class="flex min-w-0 items-center gap-2">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--success)] shadow-[0_0_5px_var(--success-glow)]" />
              <RouterLink
                v-if="group.address"
                :to="`/servers/${encodeURIComponent(group.address)}`"
                class="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-strong)]"
              >
                {{ group.serverName }}
              </RouterLink>
              <span v-else class="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
                {{ group.serverName }}
              </span>
              <span class="shrink-0 text-[10px] text-[var(--text-muted)]">{{ group.players.length }}</span>
            </div>
            <div v-if="group.mapName" class="mt-0.5 truncate pl-3.5 text-[10px] text-[var(--text-muted)]">
              {{ group.mapName }}
            </div>
            <div class="mt-1 space-y-0.5 pl-3.5">
              <RouterLink
                v-for="player in group.players"
                :key="player.playerId"
                :to="`/players/${encodeURIComponent(player.name)}`"
                class="flex items-center gap-2 rounded-md px-1 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent-strong)]"
              >
                <TeeAvatar :skin="player.skin" :size="16" />
                <span class="truncate">{{ player.clan ? `[${player.clan}] ` : '' }}{{ player.name }}</span>
              </RouterLink>
            </div>
          </div>
        </div>
      </section>

      <section class="p-3">
        <div class="mb-2 flex items-center justify-between">
          <div class="text-[11px] font-semibold text-[var(--text-secondary)]">{{ t('context.recent') }}</div>
          <RouterLink to="/history" class="text-[10px] text-[var(--accent-strong)]">{{ t('dashboard.viewAll') }}</RouterLink>
        </div>
        <div v-if="history.notifications.length === 0" class="py-3 text-center text-[11px] text-[var(--text-muted)]">
          {{ t('context.noNotifications') }}
        </div>
        <div v-else class="space-y-2">
          <div
            v-for="item in history.notifications.slice(0, 6)"
            :key="item.id"
            class="rounded-md bg-[var(--bg-soft)] p-2"
          >
            <div class="truncate text-[11px] text-[var(--text-primary)]">{{ item.title }}</div>
            <div class="mt-1 line-clamp-2 text-[10px] leading-4 text-[var(--text-muted)]">{{ item.body }}</div>
          </div>
        </div>
      </section>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { useHistoryStore } from '@/stores/history'
import type { PresenceMatch } from '@shared/contracts'
import TeeAvatar from '@/components/player/TeeAvatar.vue'
import { useUiStore } from '@/stores/ui'

const { t } = useI18n()
const app = useAppStore()
const data = useDataStore()
const history = useHistoryStore()
const ui = useUiStore()

const identityInitial = computed(() => app.identityName.slice(0, 1) || 'D')
const serverGroups = computed(() => {
  const groups = new Map<string, {
    key: string
    serverName: string
    /** 服务器地址（形如 tw-0.6+udp://1.2.3.4:8303），用于跳转服务器详情页。 */
    address: string
    mapName: string
    players: Array<{ playerId: number; name: string; clan: string; skin: PresenceMatch['skin'] }>
  }>()

  for (const player of data.onlineWatched) {
    for (const match of player.matches) {
      const key = match.serverAddress || match.serverName
      if (!key) {
        continue
      }
      const group = groups.get(key) ?? {
        key,
        serverName: match.serverName || match.serverAddress,
        address: match.serverAddress,
        mapName: match.map ?? '',
        players: []
      }
      if (!group.players.some((item) => item.playerId === player.playerId)) {
        group.players.push({
          playerId: player.playerId,
          name: player.name,
          clan: player.clan,
          skin: match.skin
        })
      }
      groups.set(key, group)
    }
  }

  return [...groups.values()].sort((left, right) =>
    left.serverName.localeCompare(right.serverName, 'zh-CN')
  )
})
</script>
