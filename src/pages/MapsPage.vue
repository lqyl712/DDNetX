<template>
  <div data-testid="page-maps" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <div class="panel flex flex-wrap items-center gap-2 p-3">
      <input v-model.trim="filters.search" class="input-control min-w-[220px] flex-1" :placeholder="t('maps.search')" @keyup.enter="loadMaps(true)" />
      <input v-model.trim="filters.type" class="input-control w-32" :placeholder="t('maps.type')" />
      <input v-model.trim="filters.mapper" class="input-control w-32" :placeholder="t('maps.mapper')" />
      <label class="flex items-center gap-1.5">
        <input
          v-model.number="filters.difficulty"
          class="input-control w-24"
          type="number"
          min="1"
          max="10"
          step="1"
          :placeholder="t('maps.difficulty')"
          :title="t('maps.difficultyHint')"
          :aria-label="t('maps.difficultyHint')"
        />
        <span class="shrink-0 text-[10px] text-[var(--text-muted)]">1–10</span>
      </label>
      <button type="button" class="toolbar-button toolbar-button-primary" :disabled="loading" @click="loadMaps(true)">
        <Search :size="13" />
        {{ t('app.search') }}
      </button>
    </div>

    <section class="panel min-h-0 flex-1 overflow-hidden">
      <PageState
        :loading="loading && maps.length === 0"
        :error="error"
        :empty="filteredMaps.length === 0"
        :has-data="maps.length > 0"
        :retry="() => loadMaps(true)"
      >
        <div class="h-full overflow-y-auto p-3">
          <div class="mb-3 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>{{ filteredMaps.length }} / {{ total }}</span>
            <span>{{ formatSourceLabel(source) }}</span>
          </div>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            <RouterLink
              v-for="map in filteredMaps"
              :key="map.name"
              :to="`/maps/${encodeURIComponent(map.name)}`"
              class="group overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel-raised)] transition-colors hover:border-[var(--border-strong)]"
            >
              <div class="aspect-[16/7] overflow-hidden bg-[var(--bg-inset)]">
                <img
                  v-if="map.thumbnail"
                  :src="map.thumbnail"
                  :alt="map.name"
                  class="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                  loading="lazy"
                />
                <div v-else class="flex h-full items-center justify-center text-[10px] text-[var(--text-muted)]">
                  {{ t('maps.noThumbnail') }}
                </div>
              </div>
              <div class="p-3">
                <div class="flex items-start gap-2">
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-[13px] font-medium">{{ map.name }}</div>
                    <div class="mt-1 truncate text-[10px] text-[var(--text-muted)]">{{ map.mapper || '—' }}</div>
                  </div>
                  <span class="shrink-0 rounded bg-[var(--amber-soft)] px-1.5 py-0.5 text-[10px] text-[var(--amber)]">
                    {{ map.difficulty || '—' }}
                  </span>
                </div>
                <div class="mt-3 grid grid-cols-2 gap-2 text-[10px]">
                  <div>
                    <div class="text-[var(--text-muted)]">{{ t('maps.points') }}</div>
                    <div class="mt-0.5 text-[var(--cyan)]">{{ map.points }}</div>
                  </div>
                  <div>
                    <div class="text-[var(--text-muted)]">{{ t('maps.type') }}</div>
                    <div class="mt-0.5 truncate">{{ map.type || '—' }}</div>
                  </div>
                </div>
              </div>
            </RouterLink>
          </div>
        </div>
      </PageState>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { MapQueryResult, MapSummary } from '@shared/contracts'
import { Search } from 'lucide-vue-next'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import PageState from '@/components/common/PageState.vue'
import { useAppStore } from '@/stores/app'
import { useUiStore } from '@/stores/ui'
import { isCacheStale, readCache, writeCache } from '@/utils/cache'
import { isMapQueryResult } from '@/utils/cache-guards'
import { formatSourceLabel } from '@/utils/format'
import { normalizeDifficulty, queryFingerprint } from '@/utils/query-normalize'

const { t } = useI18n()
const app = useAppStore()
const ui = useUiStore()

/** 上一次成功请求的查询条件，用于回显缓存与拼接缓存 key。 */
interface MapFilters {
  search: string
  type: string
  difficulty: number | undefined
  mapper: string
}

const EMPTY_FILTERS: MapFilters = { search: '', type: '', difficulty: undefined, mapper: '' }

function filtersOf(source: MapFilters): MapFilters {
  return {
    search: source.search,
    type: source.type,
    difficulty: normalizeDifficulty(source.difficulty),
    mapper: source.mapper
  }
}

/** 缓存 key 必须包含查询指纹，否则搜索结果会覆盖全量缓存。 */
function mapsCacheKey(source: MapFilters): string {
  return `maps:${queryFingerprint({ ...source })}`
}

const filters = reactive<MapFilters>({ ...EMPTY_FILTERS })
const loadedFilters = ref<MapFilters>({ ...EMPTY_FILTERS })
const cached = readCache<MapQueryResult>(mapsCacheKey(loadedFilters.value), isMapQueryResult)
const maps = ref<MapSummary[]>(cached?.maps ?? [])
const total = ref(cached?.total ?? 0)
const source = ref<MapQueryResult['source'] | 'cache'>(cached?.source ?? 'cache')
const loading = ref(false)
const error = ref('')

/** 当前请求序号：只有最新一次请求的结果可以写入 state。 */
let requestId = 0

const filteredMaps = computed(() => {
  const query = filters.search.toLowerCase()
  // 难度同样先归一化：输入框里可能是空串 / 越界值，不能拿脏值去比较。
  const difficulty = normalizeDifficulty(filters.difficulty)
  return maps.value.filter((map) => {
    if (filters.type && !map.type.toLowerCase().includes(filters.type.toLowerCase())) {
      return false
    }
    if (filters.mapper && !map.mapper.toLowerCase().includes(filters.mapper.toLowerCase())) {
      return false
    }
    if (difficulty !== undefined && map.difficulty !== difficulty) {
      return false
    }
    if (!query) {
      return true
    }
    return [map.name, map.mapper, map.type].some((value) => value.toLowerCase().includes(query))
  })
})

function applyResult(result: MapQueryResult): void {
  maps.value = result.maps
  total.value = result.total
  source.value = result.source
}

async function loadMaps(force = false): Promise<void> {
  // 归一化后再下发：空串 / NaN / 越界都不参与查询，避免后端 zod 拒绝整页。
  const query = filtersOf(filters)
  const cacheKey = mapsCacheKey(query)
  const ttlMs = (app.settings?.mapRefreshSeconds ?? 3600) * 1000
  const sameQuery = queryFingerprint({ ...query }) === queryFingerprint({ ...loadedFilters.value })
  if (!force && sameQuery && maps.value.length > 0 && !isCacheStale(cacheKey, ttlMs, isMapQueryResult)) {
    error.value = ''
    return
  }

  const ticket = ++requestId
  loading.value = true
  error.value = ''
  const api = getDdnetxApi()
  if (!api) {
    if (ticket === requestId) {
      error.value = maps.value.length > 0 ? t('state.bridgeNotReady') : t('state.bridgeRequired')
      loading.value = false
    }
    return
  }
  try {
    const result = await unwrapResult(
      api.data.getMaps({
        search: query.search || undefined,
        type: query.type || undefined,
        difficulty: query.difficulty,
        mapper: query.mapper || undefined,
        force: force || undefined
      })
    )
    if (ticket !== requestId) {
      return
    }
    applyResult(result)
    loadedFilters.value = query
    writeCache(cacheKey, result)
  } catch (cause) {
    if (ticket !== requestId) {
      return
    }
    error.value = getErrorMessage(cause)
  } finally {
    if (ticket === requestId) {
      loading.value = false
    }
  }
}

onMounted(() => {
  if (maps.value.length === 0) {
    void loadMaps()
  }
})

watch(() => ui.pageRefreshVersion.maps, () => {
  void loadMaps(true)
})
</script>
