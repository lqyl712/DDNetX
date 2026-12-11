<template>
  <div data-testid="page-map" class="h-full overflow-y-auto p-4">
    <PageState
      :loading="loading && !map"
      :error="map ? '' : error"
      :empty="!loading && !map"
      :has-data="Boolean(map)"
      :retry="() => loadMap(true)"
    >
      <div v-if="map" class="mx-auto max-w-6xl space-y-3">
        <div v-if="error" class="flex items-center gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-[11px] text-[var(--amber)]">
          <TriangleAlert :size="14" />
          {{ error }}
        </div>

        <section class="panel overflow-hidden">
          <div class="grid grid-cols-1 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.2fr)]">
            <div class="aspect-[16/8] bg-[var(--bg-inset)]">
              <img v-if="map.thumbnail" :src="map.thumbnail" :alt="map.name" class="h-full w-full object-cover" />
              <div v-else class="flex h-full items-center justify-center text-[11px] text-[var(--text-muted)]">{{ t('maps.noThumbnail') }}</div>
            </div>
            <div class="p-4">
              <div class="flex flex-wrap items-start gap-3">
                <div class="min-w-0">
                  <h2 class="truncate text-[20px] font-semibold">{{ map.name }}</h2>
                  <div class="mt-1 text-[11px] text-[var(--text-muted)]">{{ map.mapper || '—' }}</div>
                </div>
                <button type="button" class="toolbar-button ml-auto" @click="refresh">
                  <RefreshCw :size="13" :class="{ 'animate-spin': loading }" />
                  {{ t('app.refresh') }}
                </button>
              </div>
              <div class="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
                <MetricTile :label="t('maps.points')" :value="map.points" />
                <MetricTile :label="t('maps.difficulty')" :value="map.difficulty" />
                <MetricTile :label="t('maps.finishes')" :value="formatNumber(map.finishes)" />
                <MetricTile :label="t('maps.finishers')" :value="formatNumber(map.finishers)" />
              </div>
              <div class="mt-3 grid grid-cols-2 gap-2 text-[11px] md:grid-cols-4">
                <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                  <div class="text-[10px] text-[var(--text-muted)]">{{ t('maps.medianTime') }}</div>
                  <div class="mt-1 text-[var(--cyan)]">{{ formatDuration(map.medianTime) }}</div>
                </div>
                <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                  <div class="text-[10px] text-[var(--text-muted)]">{{ t('maps.release') }}</div>
                  <div class="mt-1">{{ formatDateTime(map.release) }}</div>
                </div>
                <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                  <div class="text-[10px] text-[var(--text-muted)]">{{ t('player.firstFinish') }}</div>
                  <div class="mt-1">{{ formatDateTime(map.firstFinish) }}</div>
                </div>
                <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                  <div class="text-[10px] text-[var(--text-muted)]">{{ t('player.lastFinish') }}</div>
                  <div class="mt-1">{{ formatDateTime(map.lastFinish) }}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <TabsRoot v-model="activeTab" class="panel min-h-0 overflow-hidden">
          <TabsList class="flex h-10 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
            <TabsTrigger
              value="ranks"
              class="rounded-md px-3 py-1.5 text-[11px] text-[var(--text-secondary)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[var(--accent-text)]"
            >
              {{ t('maps.ranks') }}
            </TabsTrigger>
            <TabsTrigger
              value="teams"
              class="rounded-md px-3 py-1.5 text-[11px] text-[var(--text-secondary)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[var(--accent-text)]"
            >
              {{ t('maps.teamRanks') }}
            </TabsTrigger>
            <TabsTrigger
              value="max"
              class="rounded-md px-3 py-1.5 text-[11px] text-[var(--text-secondary)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[var(--accent-text)]"
            >
              {{ t('maps.maxFinishes') }}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="ranks" class="h-[420px] overflow-auto outline-none">
            <table class="data-table" :style="{ minWidth: `${rankMinWidth}px` }">
              <colgroup>
                <col v-for="(width, index) in rankWidths" :key="index" :style="{ width: `${width}px` }" />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>
                    {{ t('ranks.rank') }}
                    <span class="col-resize-handle" @pointerdown="startRankResize(0, $event)" />
                  </th>
                  <th>
                    {{ t('ranks.player') }}
                    <span class="col-resize-handle" @pointerdown="startRankResize(1, $event)" />
                  </th>
                  <th>
                    {{ t('player.time') }}
                    <span class="col-resize-handle" @pointerdown="startRankResize(2, $event)" />
                  </th>
                  <th>
                    {{ t('history.time') }}
                    <span class="col-resize-handle" @pointerdown="startRankResize(3, $event)" />
                  </th>
                  <th :style="{ padding: 0 }" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="rank in map.ranks" :key="`${rank.rank}:${rank.player}`">
                  <td>#{{ rank.rank }}</td>
                  <td class="truncate">
                    <RouterLink :to="`/players/${encodeURIComponent(rank.player)}`" class="player-name hover:text-[var(--accent-strong)]">{{ rank.player }}</RouterLink>
                  </td>
                  <td class="text-[var(--cyan)]">{{ formatDuration(rank.time) }}</td>
                  <td>{{ formatDateTime(rank.timestamp) }}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </TabsContent>
          <TabsContent value="teams" class="h-[420px] overflow-auto outline-none">
            <table class="data-table" :style="{ minWidth: `${teamMinWidth}px` }">
              <colgroup>
                <col v-for="(width, index) in teamWidths" :key="index" :style="{ width: `${width}px` }" />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>
                    {{ t('ranks.rank') }}
                    <span class="col-resize-handle" @pointerdown="startTeamResize(0, $event)" />
                  </th>
                  <th>
                    {{ t('ranks.player') }}
                    <span class="col-resize-handle" @pointerdown="startTeamResize(1, $event)" />
                  </th>
                  <th>
                    {{ t('player.time') }}
                    <span class="col-resize-handle" @pointerdown="startTeamResize(2, $event)" />
                  </th>
                  <th>
                    {{ t('history.time') }}
                    <span class="col-resize-handle" @pointerdown="startTeamResize(3, $event)" />
                  </th>
                  <th :style="{ padding: 0 }" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="rank in map.teamRanks" :key="`${rank.rank}:${rank.players.join(',')}`">
                  <td>#{{ rank.rank }}</td>
                  <td class="truncate">{{ rank.players.join(', ') }}</td>
                  <td class="text-[var(--cyan)]">{{ formatDuration(rank.time) }}</td>
                  <td>{{ formatDateTime(rank.timestamp) }}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </TabsContent>
          <TabsContent value="max" class="h-[420px] overflow-auto outline-none">
            <table class="data-table" :style="{ minWidth: `${maxMinWidth}px` }">
              <colgroup>
                <col v-for="(width, index) in maxWidths" :key="index" :style="{ width: `${width}px` }" />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>
                    {{ t('ranks.rank') }}
                    <span class="col-resize-handle" @pointerdown="startMaxResize(0, $event)" />
                  </th>
                  <th>
                    {{ t('ranks.player') }}
                    <span class="col-resize-handle" @pointerdown="startMaxResize(1, $event)" />
                  </th>
                  <th>
                    {{ t('player.finishes') }}
                    <span class="col-resize-handle" @pointerdown="startMaxResize(2, $event)" />
                  </th>
                  <th>
                    {{ t('player.time') }}
                    <span class="col-resize-handle" @pointerdown="startMaxResize(3, $event)" />
                  </th>
                  <th :style="{ padding: 0 }" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="rank in map.maxFinishes" :key="`${rank.rank}:${rank.player}`">
                  <td>#{{ rank.rank }}</td>
                  <td class="truncate">
                    <RouterLink :to="`/players/${encodeURIComponent(rank.player)}`" class="player-name hover:text-[var(--accent-strong)]">{{ rank.player }}</RouterLink>
                  </td>
                  <td>{{ rank.num }}</td>
                  <td class="text-[var(--cyan)]">{{ formatDuration(rank.time) }}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </TabsContent>
        </TabsRoot>
      </div>
    </PageState>
  </div>
</template>

<script setup lang="ts">
import type { MapDetail } from '@shared/contracts'
import { RefreshCw, TriangleAlert } from 'lucide-vue-next'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import MetricTile from '@/components/common/MetricTile.vue'
import PageState from '@/components/common/PageState.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useUiStore } from '@/stores/ui'
import { isCacheStale, readCache, writeCache } from '@/utils/cache'
import { isMapDetail } from '@/utils/cache-guards'
import { formatDateTime, formatDuration, formatNumber } from '@/utils/format'

const { t } = useI18n()
const route = useRoute()
const app = useAppStore()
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
const map = ref<MapDetail | null>(readCache<MapDetail>(`map:${name.value}`, isMapDetail))
const loading = ref(false)
const error = ref('')
const activeTab = ref('ranks')

/** 请求序号：只有最新一次请求的结果允许写入 state，避免乱序覆盖。 */
let requestId = 0

const {
  widths: rankWidths,
  minWidth: rankMinWidth,
  startResize: startRankResize
} = useColumnResize({
  storageKey: 'ddnetx:cols:map-ranks',
  defaults: [72, 320, 140, 180]
})
const {
  widths: teamWidths,
  minWidth: teamMinWidth,
  startResize: startTeamResize
} = useColumnResize({
  storageKey: 'ddnetx:cols:map-teams',
  defaults: [72, 320, 140, 180]
})
const {
  widths: maxWidths,
  minWidth: maxMinWidth,
  startResize: startMaxResize
} = useColumnResize({
  storageKey: 'ddnetx:cols:map-max',
  defaults: [72, 320, 110, 140]
})

async function loadMap(force = false): Promise<void> {
  if (!name.value) {
    return
  }
  const cacheKey = `map:${name.value}`
  const cached = readCache<MapDetail>(cacheKey, isMapDetail)
  if (cached) {
    map.value = cached
  }
  const ttlMs = (app.settings?.mapRefreshSeconds ?? 3600) * 1000
  if (!force && cached && !isCacheStale(cacheKey, ttlMs, isMapDetail)) {
    error.value = ''
    return
  }

  const ticket = ++requestId
  loading.value = true
  error.value = ''
  const api = getDdnetxApi()
  if (!api) {
    if (ticket === requestId) {
      error.value = map.value ? t('state.bridgeNotReady') : t('state.bridgeRequired')
      loading.value = false
    }
    return
  }
  try {
    const result = await unwrapResult(api.data.getMap(name.value, force))
    if (ticket !== requestId) {
      return
    }
    map.value = result
    writeCache(cacheKey, result)
  } catch (cause) {
    if (ticket !== requestId) {
      return
    }
    map.value = cached
    error.value = getErrorMessage(cause)
  } finally {
    if (ticket === requestId) {
      loading.value = false
    }
  }
}

function refresh(): void {
  void loadMap(true)
}

// 路由参数变化是唯一的加载触发点：watch 带 immediate 后不再需要 onMounted，
// 否则首次进入会同时触发两次请求（后到的响应可能覆盖先到的）。
watch(
  name,
  () => {
    map.value = readCache<MapDetail>(`map:${name.value}`, isMapDetail)
    void loadMap()
  },
  { immediate: true }
)

// 顶栏「刷新」按钮由页面自己响应：详情页的数据不经过首页概览。
watch(
  () => ui.pageRefreshVersion.detail,
  () => {
    void loadMap(true)
  }
)
</script>
