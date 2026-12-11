<template>
  <div data-testid="page-online" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <section class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
      <div class="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3">
        <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('online.selfServer') }}</div>
        <div class="truncate text-[10px] text-[var(--text-muted)]">{{ selfServerSummary }}</div>
      </div>
      <div class="min-h-0 flex-1">
        <PageState
          :loading="data.presenceStatus === 'loading' && !selfHasClients"
          :error="data.presenceError"
          :empty="!selfHasClients"
          :has-data="selfHasClients"
          :retry="() => data.fetchPresence(true)"
        >
          <template #empty>
            <Inbox :size="22" />
            <span class="text-[12px]">{{ selfEmptyText }}</span>
            <button
              v-if="!app.identityName"
              type="button"
              class="toolbar-button"
              @click="router.push('/settings?tab=game')"
            >
              {{ t('dashboard.openSettings') }}
            </button>
          </template>

          <div class="h-full min-h-0 overflow-x-auto">
            <div class="flex h-full min-h-0 flex-col" :style="{ minWidth: `${minWidth}px` }">
              <div
                class="grid shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-table-head)] px-3 py-1 text-[10px] font-semibold text-[var(--text-muted)]"
                :style="{ gridTemplateColumns: gridTemplate }"
              >
                <span class="relative min-w-0 pr-3">
                  {{ t('online.player') }}
                  <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
                </span>
                <span class="relative min-w-0 pr-3">
                  {{ t('online.points') }}
                  <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
                </span>
                <span />
              </div>
              <div class="min-h-0 flex-1 overflow-y-auto">
                <div
                  v-for="client in selfClients"
                  :key="client.name + ':' + client.team"
                  class="grid items-center border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px]"
                  :style="{ gridTemplateColumns: gridTemplate }"
                >
                  <div class="flex min-w-0 items-center gap-2 pr-3">
                    <span
                      class="h-1.5 w-1.5 shrink-0 rounded-full"
                      :class="client.afk ? 'bg-[var(--amber)]' : 'bg-[var(--success)]'"
                    />
                    <RouterLink
                      :to="'/players/' + encodeURIComponent(client.name)"
                      class="player-name min-w-0 truncate hover:text-[var(--accent-strong)]"
                    >
                      <span :class="client.name === selfPresence?.name ? 'text-[var(--accent-strong)]' : ''">
                        {{ client.clan ? '[' + client.clan + '] ' + client.name : client.name }}
                      </span>
                      <span
                        v-if="client.name === selfPresence?.name"
                        class="ml-1 rounded bg-[var(--accent-soft)] px-1 py-0.5 text-[10px] text-[var(--accent-strong)]"
                      >
                        {{ t('online.selfBadge') }}
                      </span>
                    </RouterLink>
                    <span
                      v-if="client.afk"
                      class="rounded bg-[var(--amber-soft)] px-1 py-0.5 text-[10px] text-[var(--amber)]"
                    >
                      {{ t('online.afkBadge') }}
                    </span>
                  </div>
                  <span class="shrink-0 text-[var(--text-muted)]">{{ pointsLabel(client.name) }}</span>
                  <span />
                </div>
              </div>
            </div>
          </div>
        </PageState>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { Inbox } from 'lucide-vue-next'
import { computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import PageState from '@/components/common/PageState.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { formatNumber } from '@/utils/format'

const { t } = useI18n()
const router = useRouter()
const app = useAppStore()
const data = useDataStore()

const { gridTemplate, minWidth, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:online-self',
  defaults: [360, 90]
})

const selfPresence = computed(() => data.presence?.self ?? null)
const selfServer = computed(() => data.presence?.selfServer ?? null)
const selfOnline = computed(() => {
  const self = selfPresence.value
  return self?.state === 'online' && self.matches.length > 0
})
const selfClients = computed(() => selfServer.value?.clients ?? [])
const selfServerSummary = computed(() => {
  const server = selfServer.value
  return [
    server?.name || '—',
    server?.map || '—',
    server ? t('online.peopleCount', { n: server.clients.length }) : '—'
  ].join(' · ')
})
const selfHasClients = computed(
  () => Boolean(app.identityName) && selfOnline.value && selfClients.value.length > 0
)
const selfEmptyText = computed(() => {
  if (!app.identityName) {
    return t('online.noIdentity')
  }
  if (!selfOnline.value) {
    return t('online.selfOffline')
  }
  if (!selfServer.value) {
    return t('online.selfServerEmpty')
  }
  return t('state.noResult')
})

function pointsLabel(name: string): string {
  const entry = data.playerPointsFor(name)
  if (!entry || entry.source === 'unavailable') {
    return '—'
  }
  return formatNumber(entry.points)
}

onMounted(() => {
  if (!data.presence) {
    void data.fetchPresence()
  }
})

watch(
  () => selfClients.value.map((client) => client.name),
  (names) => {
    void data.loadPlayerPoints(names)
  },
  { immediate: true }
)
</script>
