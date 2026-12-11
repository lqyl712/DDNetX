<template>
  <div data-testid="page-rankings" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <TabsRoot v-model="activeType" class="flex min-h-0 flex-1 flex-col">
      <TabsList class="panel flex flex-wrap gap-1 p-1">
        <TabsTrigger
          v-for="item in rankTypes"
          :key="item.value"
          :value="item.value"
          class="rounded-md px-3 py-1.5 text-[11px] text-[var(--text-secondary)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[var(--accent-text)]"
        >
          {{ item.label }}
        </TabsTrigger>
      </TabsList>

      <div class="panel mt-3 flex flex-wrap items-center gap-2 p-3">
        <input v-model.trim="search" class="input-control min-w-[220px] flex-1" :placeholder="t('ranks.searchPlaceholder')" @keyup.enter="loadRanks(true)" />
        <input v-model.trim="region" class="input-control w-40" :placeholder="t('ranks.region')" />
        <button type="button" class="toolbar-button toolbar-button-primary" :disabled="loading" @click="loadRanks(true)">
          <Search :size="13" />
          {{ t('app.search') }}
        </button>
      </div>

      <TabsContent :value="activeType" class="mt-3 min-h-0 flex-1 outline-none">
        <section class="panel h-full overflow-hidden">
          <PageState
            :loading="loading && entries.length === 0"
            :error="error"
            :empty="entries.length === 0"
            :has-data="entries.length > 0"
            :retry="() => loadRanks(true)"
          >
            <div class="h-full overflow-auto">
              <table class="data-table" :style="{ minWidth: `${minWidth}px` }">
                <colgroup>
                  <col v-for="(width, index) in widths" :key="index" :style="{ width: `${width}px` }" />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      {{ t('ranks.rank') }}
                      <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
                    </th>
                    <th>
                      {{ t('ranks.player') }}
                      <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
                    </th>
                    <th>
                      {{ t('ranks.region') }}
                      <span class="col-resize-handle" @pointerdown="startResize(2, $event)" />
                    </th>
                    <th class="text-right">
                      {{ t('ranks.score') }}
                      <span class="col-resize-handle" @pointerdown="startResize(3, $event)" />
                    </th>
                    <th :style="{ padding: 0 }" />
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="entry in entries" :key="`${entry.rank}:${entry.name}`">
                    <td>#{{ entry.rank }}</td>
                    <td class="truncate">
                      <RouterLink :to="`/players/${encodeURIComponent(entry.name)}`" class="player-name hover:text-[var(--accent-strong)]">
                        {{ entry.name }}
                      </RouterLink>
                    </td>
                    <td class="truncate">{{ entry.region || '—' }}</td>
                    <td class="text-right text-[var(--cyan)]">{{ formatNumber(entry.points) }}</td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          </PageState>
        </section>
      </TabsContent>
    </TabsRoot>
  </div>
</template>

<script setup lang="ts">
import type { RankEntry, RankQuery, RankQueryResult } from '@shared/contracts'
import { Search } from 'lucide-vue-next'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import PageState from '@/components/common/PageState.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useUiStore } from '@/stores/ui'
import { isCacheStale, readCache, writeCache } from '@/utils/cache'
import { isRankQueryResult } from '@/utils/cache-guards'
import { formatNumber } from '@/utils/format'
import { queryFingerprint } from '@/utils/query-normalize'

const { t } = useI18n()
const app = useAppStore()
const ui = useUiStore()
const { widths, minWidth, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:rankings',
  defaults: [80, 320, 160, 140]
})
const rankTypes = computed<Array<{ value: RankQuery['type']; label: string }>>(() => [
  { value: 'points', label: t('ranks.points') },
  { value: 'team', label: t('ranks.team') },
  { value: 'rank', label: t('ranks.self') },
  { value: 'yearly', label: t('ranks.yearly') },
  { value: 'monthly', label: t('ranks.monthly') },
  { value: 'weekly', label: t('ranks.weekly') }
])

const activeType = ref<RankQuery['type']>('points')
const entries = ref<RankEntry[]>([])
const total = ref(0)
const source = ref<RankQueryResult['source'] | 'cache'>('cache')
const loading = ref(false)
const error = ref('')
const search = ref('')
const region = ref('')

/** 请求序号：只有最新一次请求的结果可以写入 state，避免乱序覆盖。 */
let requestId = 0

interface RankQueryShape {
  type: RankQuery['type']
  search: string
  region: string
}

function currentQuery(): RankQueryShape {
  return { type: activeType.value, search: search.value.trim(), region: region.value.trim() }
}

/** 缓存 key 必须带上查询指纹，否则搜索结果会覆盖同类型的全量缓存。 */
function ranksCacheKey(query: RankQueryShape): string {
  return `ranks:${queryFingerprint({ ...query })}`
}

function applyCachedRanks(cacheKey: string): boolean {
  const cached = readCache<RankQueryResult>(cacheKey, isRankQueryResult)
  if (!cached) {
    return false
  }
  entries.value = cached.entries
  total.value = cached.total
  source.value = cached.source
  return true
}

async function loadRanks(force = false): Promise<void> {
  const query = currentQuery()
  const cacheKey = ranksCacheKey(query)
  const ttlMs = (app.settings?.rankRefreshSeconds ?? 1800) * 1000
  const hasCache = applyCachedRanks(cacheKey)
  if (!force && hasCache && !isCacheStale(cacheKey, ttlMs, isRankQueryResult)) {
    error.value = ''
    return
  }

  const ticket = ++requestId
  loading.value = true
  error.value = ''
  const api = getDdnetxApi()
  if (!api) {
    if (ticket === requestId) {
      error.value = entries.value.length > 0 ? t('state.bridgeNotReady') : t('state.bridgeRequired')
      loading.value = false
    }
    return
  }
  try {
    const result = await unwrapResult(
      api.data.getRanks({
        type: query.type,
        search: query.search || undefined,
        region: query.region || undefined,
        limit: 200,
        force: force || undefined
      })
    )
    if (ticket !== requestId) {
      return
    }
    entries.value = result.entries
    total.value = result.total
    source.value = result.source
    writeCache(cacheKey, result)
  } catch (cause) {
    if (ticket !== requestId) {
      return
    }
    const cached = readCache<RankQueryResult>(cacheKey, isRankQueryResult)
    entries.value = cached?.entries ?? []
    total.value = cached?.total ?? 0
    source.value = cached?.source ?? 'cache'
    error.value = getErrorMessage(cause)
  } finally {
    if (ticket === requestId) {
      loading.value = false
    }
  }
}

// activeType 是唯一的「切换即加载」触发点；onMounted 不再重复触发，
// 否则首次进入会并发两次请求（后到的响应可能覆盖先到的）。
watch(
  activeType,
  () => {
    void loadRanks()
  },
  { immediate: true }
)
watch(() => ui.pageRefreshVersion.rankings, () => {
  void loadRanks(true)
})
</script>
