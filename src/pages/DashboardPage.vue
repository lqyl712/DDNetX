<template>
  <div data-testid="page-dashboard" class="h-full overflow-y-auto p-4">
    <PageState
      :loading="data.presenceStatus === 'loading' && data.onlineWatched.length === 0 && data.latestFinishes.length === 0"
      :error="data.presenceError || data.latestError || data.identityProfileError"
      :has-data="data.onlineWatched.length > 0 || data.latestFinishes.length > 0"
      :retry="() => data.refreshOverview(true)"
    >
      <div>
        <section class="panel p-3">
          <div class="mb-3 flex items-center justify-between">
            <div class="flex items-center gap-3">
              <TeeAvatar :skin="data.identityProfile?.skin" :size="32" />
              <div>
                <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('dashboard.identity') }}</div>
                <div class="mt-1 text-[18px] font-semibold">{{ app.identityName || t('dashboard.noIdentity') }}</div>
              </div>
            </div>
            <button type="button" class="toolbar-button" @click="router.push('/settings?tab=game')">
              <UserRoundCog :size="13" />
              {{ t('dashboard.openSettings') }}
            </button>
          </div>
          <div class="grid grid-cols-2 gap-2 md:grid-cols-4">
            <MetricTile bordered :label="t('dashboard.points')" :value="formatNumber(data.identityProfile?.points.points)" />
            <MetricTile bordered accent="blue" :label="t('dashboard.rank')" :value="formatRank(data.identityProfile?.points.rank)" />
            <MetricTile bordered :label="t('dashboard.watched')" :value="watchlist.enabledCount" />
            <MetricTile bordered accent="green" :label="t('dashboard.onlineCount')" :value="data.onlineWatched.length" />
          </div>
          <div v-if="data.identityProfile" class="mt-3 grid grid-cols-1 gap-2 md:grid-cols-3">
            <MetricTile :label="t('player.teamPoints')" :value="formatNumber(data.identityProfile.teamRank.points)" />
            <MetricTile :label="t('player.personalPoints')" :value="formatNumber(data.identityProfile.personalRank.points)" />
            <MetricTile :label="t('player.hours365')" :value="t('dashboard.hours', { n: data.identityProfile.hoursPlayedPast365Days.toFixed(1) })" />
          </div>
        </section>
      </div>

      <div class="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('dashboard.watchedOnline') }}</div>
            <RouterLink to="/watchlist" class="text-[11px] text-[var(--accent-strong)]">{{ t('dashboard.viewAll') }}</RouterLink>
          </div>
          <PageState
            :loading="data.presenceStatus === 'loading' && data.onlineWatched.length === 0"
            :error="data.presenceError"
            :empty="data.onlineWatched.length === 0"
            :has-data="data.onlineWatched.length > 0"
            :retry="() => data.fetchPresence(true)"
          >
            <div class="divide-y divide-[var(--border-subtle)]">
              <RouterLink
                v-for="item in topOnline"
                :key="item.playerId"
                :to="`/players/${encodeURIComponent(item.name)}`"
                class="flex items-center gap-3 px-3 py-2.5 hover:bg-[var(--bg-hover)]"
              >
                <TeeAvatar :skin="item.matches[0]?.skin" :size="16" />
                <div class="min-w-0 flex-1">
                  <div class="player-name truncate text-[var(--text-primary)]">{{ item.name }}</div>
                  <div class="truncate text-[10px] text-[var(--text-muted)]">
                    {{ serverMapLabel(item) }}
                  </div>
                </div>
                <span class="text-[10px] text-[var(--text-muted)]">
                    {{ t('dashboard.matchCount', { n: item.matches.length }) }}
                </span>
              </RouterLink>
            </div>
          </PageState>
        </section>

        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('dashboard.latestFinishes') }}</div>
            <span class="text-[10px] text-[var(--text-muted)]">{{ data.latestFinishes.length }}</span>
          </div>
          <PageState
            :loading="data.latestStatus === 'loading' && data.latestFinishes.length === 0"
            :error="data.latestError"
            :empty="data.latestFinishes.length === 0"
            :has-data="data.latestFinishes.length > 0"
            :retry="data.fetchLatest"
          >
            <div class="overflow-x-auto">
              <table class="data-table" :style="{ minWidth: `${minWidth}px` }">
                <colgroup>
                  <col v-for="(width, index) in widths" :key="index" :style="{ width: `${width}px` }" />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      {{ t('maps.title') }}
                      <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
                    </th>
                    <th>
                      {{ t('ranks.player') }}
                      <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
                    </th>
                    <th>
                      {{ t('history.server') }}
                      <span class="col-resize-handle" @pointerdown="startResize(2, $event)" />
                    </th>
                    <th class="text-right">
                      {{ t('player.time') }}
                      <span class="col-resize-handle" @pointerdown="startResize(3, $event)" />
                    </th>
                    <th :style="{ padding: 0 }" />
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="finish in topFinishes" :key="`${finish.timestamp}:${finish.name}`">
                    <td class="truncate">{{ finish.map }}</td>
                    <td class="truncate">{{ finish.visibleName || finish.name }}</td>
                    <td class="truncate">{{ finish.server }}</td>
                    <td class="text-right text-[var(--cyan)]">
                      <div>{{ finish.time }}</div>
                      <div class="text-[10px] text-[var(--text-muted)]">{{ formatRelativeTime(finish.timestamp) }}</div>
                    </td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          </PageState>
        </section>
      </div>
    </PageState>
  </div>
</template>

<script setup lang="ts">
import type { WatchedPresence } from '@shared/contracts'
import { UserRoundCog } from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import MetricTile from '@/components/common/MetricTile.vue'
import PageState from '@/components/common/PageState.vue'
import TeeAvatar from '@/components/player/TeeAvatar.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { useWatchlistStore } from '@/stores/watchlist'
import { formatNumber, formatRank, formatRelativeTime } from '@/utils/format'

const { t } = useI18n()
const app = useAppStore()
const data = useDataStore()
const watchlist = useWatchlistStore()
const router = useRouter()

const { widths, minWidth, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:dashboard-finishes',
  defaults: [200, 150, 150, 110]
})

const topOnline = computed(() => data.onlineWatched.slice(0, 8))

/**
 * 「服务器 · 地图」：两者都有才拼接，缺一个就显示另一个，
 * 都缺时显示「未知」——注意是未知而不是离线。
 */
function serverMapLabel(item: WatchedPresence): string {
  const match = item.matches[0]
  const server = match?.serverName || match?.serverAddress || ''
  const map = match?.map ?? ''
  if (server && map) {
    return `${server} · ${map}`
  }
  return server || map || t('status.unknown')
}
const topFinishes = computed(() => data.latestFinishes.slice(0, 8))
</script>
