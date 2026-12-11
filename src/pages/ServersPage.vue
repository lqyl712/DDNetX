<template>
  <div data-testid="page-servers" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <div class="panel flex flex-wrap items-center gap-2 p-3">
      <input v-model.trim="search" class="input-control min-w-[220px] flex-1" :placeholder="t('servers.search')" />
      <label class="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
        <input v-model="onlineOnly" type="checkbox" />
        {{ t('servers.onlineOnly') }}
      </label>
      <select v-model="locationFilter" class="input-control w-[150px]">
        <option value="">{{ t('servers.all') }}</option>
        <option v-for="option in locationOptions" :key="option.location" :value="option.location">
          {{ formatLocationLabel(option.location) }} ({{ option.count }})
        </option>
      </select>
      <select v-model="sortMode" class="input-control w-[130px]">
        <option value="players">{{ t('servers.sortPlayers') }}</option>
        <option value="ping">{{ t('servers.sortPing') }}</option>
        <option value="name">{{ t('servers.sortName') }}</option>
        <option value="location">{{ t('servers.sortLocation') }}</option>
      </select>
      <button type="button" class="toolbar-button toolbar-button-primary" :disabled="data.serverStatus === 'loading'" @click="loadServers(true)">
        <RefreshCw :size="13" :class="{ 'animate-spin': data.serverStatus === 'loading' }" />
        {{ t('app.refresh') }}
      </button>
      <span class="ml-auto text-[10px] text-[var(--text-muted)]">
        {{ t('servers.count', { total: data.serverTotal, shown: filteredServers.length }) }}
      </span>
    </div>

    <div
      v-if="joinError"
      class="flex items-center gap-2 rounded-md border border-[var(--danger-line)] bg-[var(--danger-soft)] px-3 py-2 text-[11px] text-[var(--danger)]"
    >
      <TriangleAlert :size="14" />
      {{ joinError }}
    </div>

    <div class="grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section class="panel min-h-0 overflow-hidden">
        <PageState
          :loading="data.serverStatus === 'loading' && data.servers.length === 0"
          :error="data.serverError"
          :empty="filteredServers.length === 0"
          :has-data="data.servers.length > 0"
          :empty-text="t('servers.empty')"
          :retry="() => loadServers(true)"
        >
          <div class="h-full min-h-0 overflow-x-auto">
            <div
              class="grid h-full min-h-0 grid-rows-[34px_minmax(0,1fr)]"
              :style="{ minWidth: `${minWidth}px` }"
            >
              <div
                class="grid items-center border-b border-[var(--border-subtle)] bg-[var(--bg-table-head)] px-3 text-[10px] font-semibold text-[var(--text-muted)]"
                :style="{ gridTemplateColumns: gridTemplate }"
              >
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('nav.servers') }}
                  <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
                </span>
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('servers.map') }}
                  <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
                </span>
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('servers.mode') }}
                  <span class="col-resize-handle" @pointerdown="startResize(2, $event)" />
                </span>
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('servers.location') }}
                  <span class="col-resize-handle" @pointerdown="startResize(3, $event)" />
                </span>
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('servers.players') }}
                  <span class="col-resize-handle" @pointerdown="startResize(4, $event)" />
                </span>
                <span class="relative min-w-0 truncate pr-3">
                  {{ t('servers.ping') }}
                  <span class="col-resize-handle" @pointerdown="startResize(5, $event)" />
                </span>
                <span class="relative text-right pr-3">
                  {{ t('servers.version') }}
                  <span class="col-resize-handle" @pointerdown="startResize(6, $event)" />
                </span>
                <span />
              </div>
              <div class="min-h-0">
                <VirtualList :items="filteredServers" :item-height="44">
                  <template #default="{ item }">
                    <button
                      type="button"
                      class="grid h-full w-full items-center border-b border-[var(--border-subtle)] px-3 text-left text-[11px] transition-colors"
                      :style="{ gridTemplateColumns: gridTemplate }"
                      :class="data.selectedServer?.address === item.address ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'"
                      @click="data.selectedServer = item"
                    >
                      <div class="flex min-w-0 items-center gap-2 pr-3">
                        <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="item.playerCount > 0 ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'" />
                        <span class="min-w-0">
                          <span class="block truncate text-[var(--text-primary)]">{{ item.name }}</span>
                          <span class="block truncate text-[10px] text-[var(--text-muted)]">{{ item.address }}</span>
                        </span>
                      </div>
                      <span class="truncate pr-3">{{ item.map }}</span>
                      <span class="truncate pr-3 text-[var(--text-muted)]">{{ item.gameType || '—' }}</span>
                      <span class="truncate pr-3 text-[var(--text-muted)]">{{ formatLocationLabel(item.location) }}</span>
                      <span class="pr-3" :class="item.playerCount > 0 ? 'text-[var(--success)]' : 'text-[var(--text-muted)]'">
                        {{ item.playerCount }}/{{ item.maxPlayers }}
                      </span>
                      <span class="pr-3 tabular-nums" :class="pingClass(item.address)">{{ formatPing(item.address) }}</span>
                      <span class="truncate text-right text-[var(--text-muted)]">{{ item.version || '—' }}</span>
                      <span />
                    </button>
                  </template>
                </VirtualList>
              </div>
            </div>
          </div>
        </PageState>
      </section>

      <aside class="panel hidden min-h-0 overflow-y-auto xl:block">
        <PageState
          :empty="!data.selectedServer"
          :empty-text="t('servers.detail')"
        >
          <div v-if="data.selectedServer" class="p-3">
            <div class="mb-3">
              <div class="text-[15px] font-semibold">{{ data.selectedServer.name }}</div>
              <div class="mt-1 text-[10px] text-[var(--text-muted)]">{{ data.selectedServer.address }}</div>
            </div>

            <div class="grid grid-cols-3 gap-2">
              <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('servers.players') }}</div>
                <div class="mt-1 text-[15px] text-[var(--success)]">{{ data.selectedServer.playerCount }}</div>
              </div>
              <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('servers.ping') }}</div>
                <div class="mt-1 truncate text-[15px] tabular-nums" :class="pingClass(data.selectedServer.address)">
                  {{ formatPing(data.selectedServer.address) }}
                </div>
              </div>
              <div class="rounded-md bg-[var(--bg-elevated)] p-2">
                <div class="text-[10px] text-[var(--text-muted)]">{{ t('servers.location') }}</div>
                <div class="mt-1 truncate text-[13px]">
                  {{ formatLocationLabel(data.selectedServer.location) }}
                </div>
              </div>
            </div>

            <dl class="mt-3 space-y-2 text-[11px]">
              <div class="flex justify-between gap-3">
                <dt class="text-[var(--text-muted)]">{{ t('servers.map') }}</dt>
                <dd class="truncate text-right">{{ data.selectedServer.map }}</dd>
              </div>
              <div class="flex justify-between gap-3">
                <dt class="text-[var(--text-muted)]">{{ t('servers.mode') }}</dt>
                <dd class="truncate text-right">{{ data.selectedServer.gameType || '—' }}</dd>
              </div>
              <div class="flex justify-between gap-3">
                <dt class="text-[var(--text-muted)]">{{ t('servers.version') }}</dt>
                <dd class="truncate text-right">{{ data.selectedServer.version || '—' }}</dd>
              </div>
            </dl>

            <div class="mt-3 flex gap-2">
              <select v-model="preferred" class="input-control flex-1">
                <option value="auto">{{ t('servers.auto') }}</option>
                <option value="ddnet">{{ t('servers.ddnet') }}</option>
                <option value="steam">{{ t('servers.steam') }}</option>
              </select>
              <button type="button" class="toolbar-button toolbar-button-primary" :disabled="joining" @click="joinSelected">
                <ExternalLink :size="13" />
                {{ t('servers.join') }}
              </button>
            </div>

            <div class="mt-4 border-t border-[var(--border-subtle)] pt-3">
              <div class="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">{{ t('servers.clients') }}</div>
              <div v-if="data.selectedServer.clients.length === 0" class="py-4 text-center text-[11px] text-[var(--text-muted)]">—</div>
              <div v-else class="space-y-1">
                <div v-for="client in data.selectedServer.clients" :key="`${client.name}:${client.team}`" class="flex items-center gap-2 rounded-md bg-[var(--bg-elevated)] px-2 py-1.5 text-[11px]">
                  <span class="h-1.5 w-1.5 rounded-full" :class="client.afk ? 'bg-[var(--amber)]' : 'bg-[var(--success)]'" />
                  <span class="player-name min-w-0 flex-1 truncate">{{ client.clan ? `[${client.clan}] ` : '' }}{{ client.name }}</span>
                  <span class="text-[var(--text-muted)]">{{ formatClientScore(client.score, data.selectedServer.clientScoreKind) }}</span>
                </div>
              </div>
            </div>
          </div>
        </PageState>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ServerSort } from '@shared/contracts'
import { ExternalLink, RefreshCw, TriangleAlert } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getErrorMessage } from '@/api/client'
import PageState from '@/components/common/PageState.vue'
import VirtualList from '@/components/common/VirtualList.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { formatClientScore, formatLocationLabel } from '@/utils/format'
import { buildLocationOptions, filterServers, sortServers } from '@/utils/server-list'

/** 请求全量服务器：官方 master 约 1.4k 台，超出后端上限时自动截断。 */
const SERVER_LIST_LIMIT = 2000
/** 列表变化后延迟探测，避免输入搜索时频繁发包。 */
const PING_DEBOUNCE_MS = 200

const { t } = useI18n()
const app = useAppStore()
const data = useDataStore()
const { gridTemplate, minWidth, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:servers',
  defaults: [260, 110, 100, 90, 80, 70, 60]
})
const search = ref('')
const onlineOnly = ref(false)
const locationFilter = ref('')
const sortMode = ref<ServerSort>('players')
const preferred = ref<'ddnet' | 'steam' | 'auto'>(app.settings?.joinPreferred ?? 'auto')

watch(
  () => app.settings?.joinPreferred,
  (value) => {
    preferred.value = value ?? 'auto'
  }
)

const joining = ref(false)
const joinError = ref('')

/** 地区筛选项由已加载的服务器动态推导，避免硬编码地区表。 */
const locationOptions = computed(() => buildLocationOptions(data.servers))

const filteredServers = computed(() =>
  sortServers(
    filterServers(data.servers, {
      search: search.value,
      onlineOnly: onlineOnly.value,
      location: locationFilter.value
    }),
    sortMode.value,
    data.pingFor
  )
)

function formatPing(address: string): string {
  const ping = data.pingFor(address)
  if (ping === undefined) {
    return '…'
  }
  return ping === null ? '—' : `${ping} ms`
}

function pingClass(address: string): string {
  const ping = data.pingFor(address)
  if (typeof ping !== 'number') {
    return 'text-[var(--text-muted)]'
  }
  if (ping < 80) {
    return 'text-[var(--success)]'
  }
  if (ping < 160) {
    return 'text-[var(--amber)]'
  }
  return 'text-[var(--danger)]'
}

let pingTimer: ReturnType<typeof setTimeout> | undefined

function schedulePing(): void {
  if (pingTimer) {
    clearTimeout(pingTimer)
  }
  pingTimer = setTimeout(() => {
    void data.loadServerPings(filteredServers.value.map((server) => server.address))
  }, PING_DEBOUNCE_MS)
}

// 只在「待探测地址集合」变化时重新发包；按延迟排序引起的位置变化不会重复探测。
watch(
  () => filteredServers.value.map((server) => server.address).join('\n'),
  () => schedulePing(),
  { immediate: true }
)

onBeforeUnmount(() => {
  if (pingTimer) {
    clearTimeout(pingTimer)
  }
})

async function loadServers(force = false): Promise<void> {
  if (force) {
    data.resetServerPings()
  }
  await data.fetchServers({ limit: SERVER_LIST_LIMIT }, force)
}

async function joinSelected(): Promise<void> {
  if (!data.selectedServer) {
    return
  }
  joining.value = true
  joinError.value = ''
  try {
    await data.joinServer(data.selectedServer, preferred.value)
  } catch (cause) {
    joinError.value = getErrorMessage(cause)
  } finally {
    joining.value = false
  }
}

onMounted(() => {
  // 首页刷新只取前 100 台，这里补全，否则会「看不到中国服务器」。
  if (data.servers.length === 0 || data.servers.length < data.serverTotal) {
    void loadServers()
  }
})
</script>
