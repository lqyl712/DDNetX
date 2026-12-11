<template>
  <div data-testid="page-history" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <div class="panel flex flex-wrap items-center gap-2 p-2">
      <div class="flex flex-wrap items-center gap-1">
        <button
          type="button"
          class="rounded-md px-2.5 py-1 text-[11px] transition-colors"
          :class="activeTypes.length === 0
            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'"
          @click="activeTypes = []"
        >
          {{ t('app.all') }}
        </button>
        <button
          v-for="item in availableTypes"
          :key="item.value"
          type="button"
          class="rounded-md px-2.5 py-1 text-[11px] transition-colors"
          :class="activeTypes.includes(item.value)
            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'"
          @click="toggleType(item.value)"
        >
          {{ item.label }}
        </button>
      </div>

      <div class="ml-auto flex flex-wrap items-center gap-2">
        <input v-model.trim="search" class="input-control min-w-[200px]" :placeholder="t('history.searchPlaceholder')" />
        <input v-model="filters.from" class="input-control w-36" type="date" :aria-label="t('history.from')" @change="loadEvents" />
        <input v-model="filters.to" class="input-control w-36" type="date" :aria-label="t('history.to')" @change="loadEvents" />
        <button type="button" class="toolbar-button" @click="history.exportHistory('json')">
          <FileJson :size="13" />
          {{ t('history.exportJson') }}
        </button>
        <button type="button" class="toolbar-button" @click="history.exportHistory('csv')">
          <FileSpreadsheet :size="13" />
          {{ t('history.exportCsv') }}
        </button>
        <button type="button" class="toolbar-button toolbar-button-danger" @click="clearHistory">
          <Trash2 :size="13" />
          {{ t('history.clear') }}
        </button>
      </div>
    </div>

    <section class="panel min-h-0 flex-1 overflow-hidden">
      <PageState
        :loading="history.eventsStatus === 'loading' && history.events.length === 0"
        :error="history.eventsError"
        :empty="displayEvents.length === 0"
        :has-data="history.events.length > 0"
        :retry="loadEvents"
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
                  {{ t('history.time') }}
                  <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
                </th>
                <th>
                  {{ t('history.type') }}
                  <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
                </th>
                <th>
                  {{ t('history.player') }}
                  <span class="col-resize-handle" @pointerdown="startResize(2, $event)" />
                </th>
                <th>
                  {{ t('history.map') }}
                  <span class="col-resize-handle" @pointerdown="startResize(3, $event)" />
                </th>
                <th>
                  {{ t('history.server') }}
                  <span class="col-resize-handle" @pointerdown="startResize(4, $event)" />
                </th>
                <th :style="{ padding: 0 }" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="event in displayEvents" :key="event.id" class="[&_td]:py-1.5">
                <td class="truncate text-[var(--text-muted)]" :title="formatDateTime(event.createdAt)">
                  {{ formatShortDateTime(event.createdAt) }}
                </td>
                <td>
                  <span class="rounded px-1.5 py-0.5 text-[10px]" :class="typeBadgeClass(event.type)">
                    {{ eventLabel(event.type) }}
                  </span>
                </td>
                <td class="truncate">
                  <RouterLink
                    v-if="event.playerName"
                    :to="`/players/${encodeURIComponent(event.playerName)}`"
                    class="player-name hover:text-[var(--accent-strong)]"
                  >
                    {{ event.playerName }}
                  </RouterLink>
                  <span v-else class="text-[var(--text-muted)]">—</span>
                </td>
                <td class="truncate">
                  <span v-if="event.type === 'rename'" class="inline-flex min-w-0 items-center gap-2">
                    <span class="truncate">{{ renameFrom(event) }}</span>
                    <span class="text-[var(--text-muted)]">→</span>
                    <span class="truncate">{{ renameTo(event) }}</span>
                  </span>
                  <RouterLink
                    v-else-if="event.map"
                    :to="`/maps/${encodeURIComponent(event.map)}`"
                    class="truncate hover:text-[var(--accent-strong)]"
                  >
                    {{ event.map }}
                  </RouterLink>
                  <span v-else class="text-[var(--text-muted)]">—</span>
                </td>
                <td class="truncate text-[var(--text-muted)]">
                  {{ event.type === 'rename' ? '—' : event.serverName || event.serverAddress || '—' }}
                </td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </PageState>
    </section>

    <AppConfirm
      v-model="confirmOpen"
      :title="t('history.clear')"
      :message="t('history.clearConfirm')"
      @confirm="clearConfirmed"
    />
  </div>
</template>

<script setup lang="ts">
import type { HistoryEvent, HistoryQuery } from '@shared/contracts'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FileJson, FileSpreadsheet, Trash2 } from 'lucide-vue-next'
import AppConfirm from '@/components/common/AppConfirm.vue'
import PageState from '@/components/common/PageState.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useHistoryStore } from '@/stores/history'
import { formatDateTime, formatShortDateTime } from '@/utils/format'
import { toHistoryFromIso, toHistoryToIso } from '@/utils/history-date'

const { t } = useI18n()
const history = useHistoryStore()
const { widths, minWidth, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:history',
  defaults: [128, 112, 176, 300, 220]
})
const filters = reactive<Pick<HistoryQuery, 'from' | 'to'>>({
  from: undefined,
  to: undefined
})
const search = ref('')
const activeTypes = ref<HistoryEvent['type'][]>([])
const confirmOpen = ref(false)

const TYPE_LABELS = computed<Record<HistoryEvent['type'], string>>(() => ({
  online: t('status.online'),
  offline: t('status.offline'),
  'server-change': t('history.serverChange'),
  rename: t('history.rename'),
  finish: t('settings.finishNotify'),
  'rank-milestone': t('settings.milestoneNotify')
}))

const TYPE_ORDER: HistoryEvent['type'][] = [
  'online',
  'offline',
  'server-change',
  'rename',
  'finish',
  'rank-milestone'
]

const TYPE_BADGE_CLASS: Record<HistoryEvent['type'], string> = {
  online: 'bg-[var(--success-soft)] text-[var(--success)]',
  offline: 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
  'server-change': 'bg-[var(--cyan-soft)] text-[var(--cyan)]',
  rename: 'bg-[var(--violet-soft)] text-[var(--violet)]',
  finish: 'bg-[var(--accent-soft)] text-[var(--accent-text)]',
  'rank-milestone': 'bg-[var(--amber-soft)] text-[var(--amber)]'
}

const availableTypes = computed(() => {
  const present = new Set(history.events.map((event) => event.type))
  return TYPE_ORDER.filter((type) => present.has(type)).map((value) => ({
    value,
    label: TYPE_LABELS.value[value]
  }))
})

const displayEvents = computed(() => {
  const query = search.value.trim().toLowerCase()
  return history.events.filter((event) => {
    if (activeTypes.value.length > 0 && !activeTypes.value.includes(event.type)) {
      return false
    }
    if (!query) {
      return true
    }
    return [
      event.playerName,
      event.serverName,
      event.serverAddress,
      event.map,
      renameFrom(event),
      renameTo(event)
    ].some((value) => value.toLowerCase().includes(query))
  })
})

function renameFrom(event: HistoryEvent): string {
  return String(event.payload.from ?? '')
}

function renameTo(event: HistoryEvent): string {
  return String(event.payload.to ?? '')
}

function eventLabel(type: HistoryEvent['type']): string {
  return TYPE_LABELS.value[type] ?? type
}

function typeBadgeClass(type: HistoryEvent['type']): string {
  return TYPE_BADGE_CLASS[type] ?? 'bg-[var(--bg-chip)] text-[var(--text-muted)]'
}

function toggleType(type: HistoryEvent['type']): void {
  activeTypes.value = activeTypes.value.includes(type)
    ? activeTypes.value.filter((item) => item !== type)
    : [...activeTypes.value, type]
}

async function loadEvents(): Promise<void> {
  await history.queryEvents({
    from: toHistoryFromIso(filters.from),
    to: toHistoryToIso(filters.to),
    limit: 500
  })
}

function clearHistory(): void {
  confirmOpen.value = true
}

async function clearConfirmed(): Promise<void> {
  await history.clearHistory()
}

onMounted(() => {
  if (history.events.length === 0) {
    void loadEvents()
  }
})
</script>

