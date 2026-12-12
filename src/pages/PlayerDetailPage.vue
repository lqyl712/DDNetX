<template>
  <div data-testid="page-player" class="h-full overflow-y-auto p-4">
    <PageState
      :loading="loading && !profile"
      :error="profile ? '' : error"
      :empty="!loading && !profile"
      :has-data="Boolean(profile)"
      :retry="() => loadProfile(true)"
    >
      <div v-if="profile" class="mx-auto max-w-6xl space-y-3">
        <div v-if="error" class="flex items-center gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-[11px] text-[var(--amber)]">
          <TriangleAlert :size="14" />
          {{ error }}
        </div>

        <section class="panel grid grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_180px]">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-3">
              <div class="flex h-12 w-12 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[20px] font-semibold text-[var(--accent-text)]">
                {{ profile.name.slice(0, 1) }}
              </div>
              <div class="min-w-0">
                <h2 class="truncate text-[20px] font-semibold">{{ profile.name }}</h2>
                <div class="mt-1 text-[10px] text-[var(--text-muted)]">
                  {{ formatSourceLabel(profile.source) }} · {{ formatDateTime(profile.fetchedAt) }}
                </div>
              </div>
              <button type="button" class="toolbar-button ml-auto" @click="refresh">
                <RefreshCw :size="13" :class="{ 'animate-spin': loading }" />
                {{ t('app.refresh') }}
              </button>
            </div>

            <div class="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
              <MetricTile :label="t('player.totalPoints')" :value="formatNumber(profile.points.points)" :rank="profile.points.rank" />
              <MetricTile :label="t('player.teamPoints')" :value="formatNumber(profile.teamRank.points)" :rank="profile.teamRank.rank" />
              <MetricTile :label="t('player.personalPoints')" :value="formatNumber(profile.personalRank.points)" :rank="profile.personalRank.rank" />
              <MetricTile :label="t('player.hours365')" :value="formatNumber(profile.hoursPlayedPast365Days)" :unit="t('player.hoursUnit')" />
            </div>
          </div>
          <div class="flex items-center justify-center border-t border-[var(--border-subtle)] pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
            <TeePreview :skin="profile.skin" />
          </div>
        </section>

        <section class="panel overflow-hidden" data-testid="player-current-status">
          <div class="flex h-11 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.currentStatus') }}</div>
            <span
              v-if="online.state === 'online'"
              class="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]"
            >
              {{ t('player.playingOn') }}
            </span>
          </div>

          <div v-if="online.state === 'online' && online.match" class="p-3">
            <div class="flex flex-wrap items-center gap-2 text-[12px]">
              <span class="h-2 w-2 shrink-0 rounded-full bg-[var(--success)] shadow-[0_0_7px_var(--success-glow)]" />
              <span class="font-medium text-[var(--success)]">{{ t('player.playingOn') }}</span>
            </div>
            <div class="mt-2 grid grid-cols-1 gap-2 text-[11px] md:grid-cols-3">
              <div class="min-w-0">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('player.currentServer') }}</div>
                <RouterLink
                  v-if="online.match.serverAddress"
                  :to="`/servers/${encodeURIComponent(online.match.serverAddress)}`"
                  class="mt-0.5 block truncate text-[var(--text-primary)] hover:text-[var(--accent-strong)]"
                  data-testid="player-current-server"
                >
                  {{ online.match.serverName || online.match.serverAddress }}
                </RouterLink>
                <div v-else class="mt-0.5 truncate text-[var(--text-muted)]" data-testid="player-current-server">
                  —
                </div>
              </div>
              <div class="min-w-0">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('player.currentMap') }}</div>
                <RouterLink
                  v-if="online.match.map"
                  :to="`/maps/${encodeURIComponent(online.match.map)}`"
                  class="mt-0.5 block truncate text-[var(--text-primary)] hover:text-[var(--accent-strong)]"
                  data-testid="player-current-map"
                >
                  {{ online.match.map }}
                </RouterLink>
                <div v-else class="mt-0.5 text-[var(--text-muted)]">—</div>
              </div>
              <div class="min-w-0">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('player.currentSince') }}</div>
                <div class="mt-0.5 truncate text-[var(--text-primary)]" data-testid="player-current-since">
                  {{ onlineSinceLabel }}
                </div>
              </div>
            </div>
            <div class="mt-3 flex justify-end">
              <button
                type="button"
                class="toolbar-button toolbar-button-primary"
                :disabled="joining"
                @click="joinCurrentServer"
              >
                <LogIn :size="13" />
                {{ t('player.joinNow') }}
              </button>
            </div>
          </div>

          <div v-else-if="online.state === 'offline'" class="p-3">
            <div class="flex flex-wrap items-center gap-2 text-[12px]">
              <span class="h-2 w-2 shrink-0 rounded-full bg-[var(--text-muted)]" />
              <span class="font-medium text-[var(--text-secondary)]">{{ t('player.offlineConfirmed') }}</span>
            </div>
            <div v-if="lastSeenLabel" class="mt-1.5 text-[11px] text-[var(--text-muted)]">
              {{ t('player.lastSeen') }} {{ lastSeenLabel }}
            </div>
          </div>

          <div v-else class="p-3">
            <div class="flex flex-wrap items-center gap-2 text-[12px]">
              <span class="h-2 w-2 shrink-0 rounded-full bg-[var(--text-muted)] opacity-40" />
              <span class="font-medium text-[var(--text-secondary)]">{{ t('player.notObserved') }}</span>
            </div>
            <div class="mt-1.5 text-[11px] leading-4 text-[var(--text-muted)]">
              {{ t('player.statusUnknownHint') }}
            </div>
          </div>
        </section>

        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.mapProgress') }}</div>
            <span class="text-[10px] text-[var(--text-muted)]">{{ typeProgress.length }}</span>
          </div>
          <div v-if="typeProgress.length === 0" class="py-6 text-center text-[11px] text-[var(--text-muted)]">—</div>
          <ul v-else class="divide-y divide-[var(--border-subtle)]">
            <li
              v-for="entry in progressRows"
              :key="entry.type"
              :class="['px-3 py-2.5', entry.isTotal && 'bg-[var(--bg-soft)]']"
            >
              <div class="flex items-center justify-between gap-2">
                <div
                  :class="[
                    'min-w-0 flex-1 truncate text-[12px]',
                    entry.isTotal ? 'font-semibold text-[var(--text)]' : 'text-[var(--text-secondary)]'
                  ]"
                >
                  {{ entry.isTotal ? t('player.total') : mapTypeLabel(entry.type) }}
                </div>
                <span
                  v-if="entry.rank != null"
                  class="shrink-0 text-[10px] text-[var(--text-muted)]"
                >NO.{{ entry.rank }}</span>
              </div>

              <div class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
                <div>
                  <div class="flex items-center justify-between text-[11px]">
                    <span class="tabular-nums text-[var(--cyan)]">
                      {{ formatNumber(entry.pointsEarned) }}<span class="text-[var(--text-muted)]">/{{ formatNumber(entry.pointsTotal) }}</span>
                    </span>
                    <span class="tabular-nums text-[var(--text-muted)]">{{ pointsPct(entry) }}%</span>
                  </div>
                  <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
                    <div
                      class="h-full rounded-full bg-[var(--cyan)] transition-[width]"
                      :style="{ width: pointsPct(entry) + '%' }"
                    />
                  </div>
                  <div class="mt-0.5 text-[10px] text-[var(--text-muted)]">{{ t('player.mileage') }}</div>
                </div>
                <div>
                  <div class="flex items-center justify-between text-[11px]">
                    <span class="tabular-nums">
                      {{ entry.completed }}<span class="text-[var(--text-muted)]">/{{ entry.total }}</span>
                    </span>
                    <span class="tabular-nums text-[var(--text-muted)]">{{ completedPct(entry) }}%</span>
                  </div>
                  <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
                    <div
                      class="h-full rounded-full bg-[var(--success)] transition-[width]"
                      :style="{ width: completedPct(entry) + '%' }"
                    />
                  </div>
                  <div class="mt-0.5 text-[10px] text-[var(--text-muted)]">{{ t('player.completion') }}</div>
                </div>
              </div>
            </li>
          </ul>
        </section>

        <section class="panel overflow-hidden">
          <div class="flex h-11 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.recentFinishes') }}</div>
            <span class="text-[10px] text-[var(--text-muted)]">{{ profile.lastFinishes.length }}</span>
          </div>
          <div v-if="profile.lastFinishes.length === 0" class="py-6 text-center text-[11px] text-[var(--text-muted)]">—</div>
          <div v-else class="overflow-x-auto">
            <table class="data-table" :style="{ minWidth: `${finishMinWidth}px` }">
              <colgroup>
                <col v-for="(width, index) in finishWidths" :key="index" :style="{ width: `${width}px` }" />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>
                    {{ t('maps.title') }}
                    <span class="col-resize-handle" @pointerdown="startFinishResize(0, $event)" />
                  </th>
                  <th>
                    {{ t('player.time') }}
                    <span class="col-resize-handle" @pointerdown="startFinishResize(1, $event)" />
                  </th>
                  <th>
                    {{ t('maps.type') }}
                    <span class="col-resize-handle" @pointerdown="startFinishResize(2, $event)" />
                  </th>
                  <th>
                    {{ t('history.time') }}
                    <span class="col-resize-handle" @pointerdown="startFinishResize(3, $event)" />
                  </th>
                  <th :style="{ padding: 0 }" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="finish in profile.lastFinishes" :key="`${finish.timestamp}:${finish.map}`">
                  <td class="truncate">
                    <RouterLink :to="`/maps/${encodeURIComponent(finish.map)}`" class="map-name hover:text-[var(--accent-strong)]">
                      {{ finish.map }}
                    </RouterLink>
                  </td>
                  <td class="text-[var(--cyan)]">{{ formatDuration(finish.time) }}</td>
                  <td>{{ mapTypeLabel(finish.type) }}</td>
                  <td>{{ formatDateTime(finish.timestamp) }}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <div class="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <section class="panel p-3">
            <div class="mb-2 text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.periodRank') }}</div>
            <div class="space-y-2">
              <MetricTile variant="bar" :label="t('player.weekly')" :value="formatNumber(profile.weekly.points)" :rank="profile.weekly.rank" />
              <MetricTile variant="bar" :label="t('player.monthly')" :value="formatNumber(profile.monthly.points)" :rank="profile.monthly.rank" />
              <MetricTile variant="bar" :label="t('player.yearly')" :value="formatNumber(profile.yearly.points)" :rank="profile.yearly.rank" />
            </div>
          </section>
          <section class="panel p-3">
            <div class="mb-2 text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.favoriteServer') }}</div>
            <div class="truncate rounded-md bg-[var(--bg-elevated)] px-3 py-2 text-[11px]">
              {{ profile.favoriteServer.server || '—' }}
            </div>
          </section>
        </div>

        <div class="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.6fr)]">
          <section class="panel p-3">
            <div class="mb-3 text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.activity') }}</div>
            <ActivityHeatmap :days="profile.activity" />
          </section>
          <section class="panel p-3">
            <div class="mb-3 text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('player.partners') }}</div>
            <div v-if="profile.favoritePartners.length === 0" class="py-5 text-center text-[11px] text-[var(--text-muted)]">—</div>
            <div v-else class="space-y-2">
              <div v-for="partner in profile.favoritePartners.slice(0, 10)" :key="partner.name" class="flex items-center gap-2 text-[11px]">
                <RouterLink :to="`/players/${encodeURIComponent(partner.name)}`" class="player-name min-w-0 flex-1 truncate hover:text-[var(--accent-strong)]">
                  {{ partner.name }}
                </RouterLink>
                <span class="text-[var(--text-muted)]">{{ partner.finishes }}</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </PageState>
  </div>
</template>

<script setup lang="ts">
import type { PlayerDetail } from '@shared/contracts'
import { LogIn, RefreshCw, TriangleAlert } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import MetricTile from '@/components/common/MetricTile.vue'
import PageState from '@/components/common/PageState.vue'
import ActivityHeatmap from '@/components/player/ActivityHeatmap.vue'
import TeePreview from '@/components/player/TeePreview.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { isCacheStale, readCache, writeCache } from '@/utils/cache'
import { isPlayerDetail } from '@/utils/cache-guards'
import { compareTypeOrder, mapTypeLabel } from '@/utils/map-type'
import { resolvePlayerOnline } from '@/utils/player-online'
import {
  formatDateTime,
  formatDuration,
  formatNumber,
  formatOnlineDuration,
  formatSourceLabel
} from '@/utils/format'

const { t } = useI18n()
const route = useRoute()
const app = useAppStore()
const data = useDataStore()
const ui = useUiStore()

/**
 * vue-router 4 已经对 `route.params` 做过一次 decodeURIComponent。
 * 这里再解一次会在名字含 `%`（例如 `100%`）时抛 URIError，整页白屏。
 * 仅在极少数手工构造、仍带转义序列的链接上做一次容错解码。
 */
function routeParamName(value: unknown): string {
  const raw = String(value ?? '')
  if (!raw.includes('%')) {
    return raw
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const name = computed(() => routeParamName(route.params.name))
const profile = ref<PlayerDetail | null>(
  readCache<PlayerDetail>(`player:${name.value}`, isPlayerDetail)
)
const loading = ref(false)
const error = ref('')

/** 请求序号：只有最新一次请求的结果允许写入 state，避免乱序覆盖。 */
let requestId = 0

const {
  widths: finishWidths,
  minWidth: finishMinWidth,
  startResize: startFinishResize
} = useColumnResize({
  storageKey: 'ddnetx:cols:player-finishes',
  defaults: [320, 110, 130, 180]
})

/** 当前在线状态：以关注快照为主，服务器列表作为补充证据（永远不判离线）。 */
const online = computed(() =>
  resolvePlayerOnline(name.value, data.presence, data.servers)
)

const watchedPresence = computed(() => {
  const target = name.value.trim().toLocaleLowerCase()
  if (!target) {
    return null
  }
  return (
    data.presence?.watched.find(
      (item) => item.name.trim().toLocaleLowerCase() === target
    ) ?? null
  )
})

/**
 * 在线时长只在「关注快照」有 lastChangedAt 时才有意义。
 * 走服务器列表（source === 'servers'）时没有起始时刻，显示 '—'。
 */
const onlineSinceLabel = computed(() => {
  if (online.value.source !== 'presence') {
    return '—'
  }
  return formatOnlineDuration(watchedPresence.value?.lastChangedAt)
})

const lastSeenLabel = computed(() => {
  const lastSeenAt = watchedPresence.value?.lastSeenAt
  return lastSeenAt ? formatDateTime(lastSeenAt) : ''
})

const joining = ref(false)

async function joinCurrentServer(): Promise<void> {
  const address = online.value.match?.serverAddress
  if (!address || joining.value) {
    return
  }
  joining.value = true
  try {
    await data.joinServerAddress(address)
  } catch (cause) {
    error.value = getErrorMessage(cause)
  } finally {
    joining.value = false
  }
}

const typeProgress = computed(() =>
  [...(profile.value?.typeProgress ?? [])].sort((left, right) =>
    compareTypeOrder(left.type, right.type)
  )
)

interface ProgressRow {
  type: string
  isTotal?: boolean
  pointsEarned: number
  pointsTotal: number
  completed: number
  total: number
  rank: number | null
}

// 顶部「总计」行：积分来自顶层 points（官方权威聚合），完成度由各类型累加得出。
const progressRows = computed<ProgressRow[]>(() => {
  const list = typeProgress.value.map((entry) => ({
    type: entry.type,
    pointsEarned: entry.pointsEarned,
    pointsTotal: entry.pointsTotal,
    completed: entry.completed,
    total: entry.total,
    rank: entry.rank
  }))
  const completedSum = list.reduce((sum, entry) => sum + entry.completed, 0)
  const totalSum = list.reduce((sum, entry) => sum + entry.total, 0)
  const pointsTotalSum = list.reduce((sum, entry) => sum + entry.pointsTotal, 0)
  const totalRow: ProgressRow = {
    type: '__total__',
    isTotal: true,
    pointsEarned: profile.value?.points.points ?? 0,
    pointsTotal: profile.value?.points.total ?? pointsTotalSum,
    completed: completedSum,
    total: totalSum,
    rank: profile.value?.points.rank ?? null
  }
  return [totalRow, ...list]
})

function pointsPct(row: ProgressRow): number {
  return row.pointsTotal > 0 ? Math.round((row.pointsEarned / row.pointsTotal) * 100) : 0
}

function completedPct(row: ProgressRow): number {
  return row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
}

async function loadProfile(force = false): Promise<void> {
  if (!name.value) {
    return
  }
  const cacheKey = `player:${name.value}`
  const cached = readCache<PlayerDetail>(cacheKey, isPlayerDetail)
  if (cached) {
    profile.value = cached
    data.applyPlayerDetailPoints(cached)
  }
  const ttlMs = (app.settings?.playerRefreshSeconds ?? 300) * 1000
  if (!force && cached && !isCacheStale(cacheKey, ttlMs, isPlayerDetail)) {
    error.value = ''
    return
  }

  const ticket = ++requestId
  loading.value = true
  error.value = ''
  const api = getDdnetxApi()
  if (!api) {
    if (ticket === requestId) {
      error.value = profile.value ? t('state.bridgeNotReady') : t('state.bridgeRequired')
      loading.value = false
    }
    return
  }
  try {
    const result = await unwrapResult(api.data.getPlayer(name.value, force))
    if (ticket !== requestId) {
      return
    }
    profile.value = result
    writeCache(cacheKey, result)
    data.applyPlayerDetailPoints(result)
  } catch (cause) {
    if (ticket !== requestId) {
      return
    }
    profile.value = cached
    error.value = getErrorMessage(cause)
  } finally {
    if (ticket === requestId) {
      loading.value = false
    }
  }
}

function refresh(): void {
  void loadProfile(true)
}

// 路由参数变化是唯一的加载触发点：watch 带 immediate 后不再需要 onMounted，
// 否则首次进入会同时触发两次请求（后到的响应可能覆盖先到的）。
watch(
  name,
  () => {
    profile.value = readCache<PlayerDetail>(`player:${name.value}`, isPlayerDetail)
    void loadProfile()
  },
  { immediate: true }
)

// 顶栏「刷新」按钮由页面自己响应：详情页的数据不经过首页概览。
watch(
  () => ui.pageRefreshVersion.detail,
  () => {
    void loadProfile(true)
  }
)
</script>

