<template>
  <div data-testid="page-watchlist" class="flex h-full min-h-0 flex-col gap-3 p-4">
    <div class="panel flex flex-wrap items-center gap-2 p-3">
      <div class="mr-auto">
        <div class="text-[12px] font-semibold text-[var(--text-secondary)]">{{ t('watchlist.mode') }}</div>
        <div class="mt-0.5 text-[10px] text-[var(--text-muted)]">
          {{ watchlist.mode === 'config' ? t('watchlist.config') : t('watchlist.independent') }}
        </div>
      </div>
      <select
        class="input-control"
        :value="watchlist.mode"
        @change="handleModeChange"
      >
        <option value="independent">{{ t('watchlist.independent') }}</option>
        <option value="config">{{ t('watchlist.config') }}</option>
      </select>
      <button type="button" class="toolbar-button" :disabled="watchlist.mutationPending" @click="watchlist.importFromConfig">
        <Import :size="13" />
        {{ t('watchlist.importConfig') }}
      </button>
      <button type="button" class="toolbar-button" :disabled="watchlist.mutationPending" @click="watchlist.loadConfigSnapshot">
        <Files :size="13" />
        {{ t('watchlist.snapshot') }}
      </button>
      <span class="ml-auto text-[11px] tabular-nums text-[var(--text-muted)]" data-testid="watchlist-summary">
        {{ t('watchlist.onlineSummary', { online: onlineCount, total: watchlist.players.length }) }}
      </span>
      <button type="button" class="toolbar-button toolbar-button-primary" @click="openCreate">
        <Plus :size="13" />
        {{ t('watchlist.addPlayer') }}
      </button>
    </div>

    <div
      v-if="watchlist.hasConflict"
      class="flex items-center gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-[11px] text-[var(--amber)]"
    >
      <TriangleAlert :size="14" />
      {{ t('watchlist.conflict') }}
    </div>

    <section class="panel min-h-0 flex-1 overflow-hidden">
      <PageState
        :loading="watchlist.status === 'loading' && watchlist.players.length === 0"
        :error="watchlist.error"
        :empty="watchlist.players.length === 0"
        :has-data="watchlist.players.length > 0"
        :retry="watchlist.fetchPlayers"
      >
        <div class="grid h-full min-h-0 grid-rows-[34px_minmax(0,1fr)]">
          <div
            class="grid items-center border-b border-[var(--border-subtle)] bg-[var(--bg-table-head)] px-3 text-[10px] font-semibold text-[var(--text-muted)]"
            :style="{ gridTemplateColumns: gridTemplate }"
          >
            <span class="relative flex min-w-0 items-center gap-1.5 pr-3">
              <Star :size="11" />
              <span class="truncate">{{ t('watchlist.player') }}</span>
              <span class="col-resize-handle" @pointerdown="startResize(0, $event)" />
            </span>
            <span class="relative min-w-0 truncate pr-3">
              {{ t('watchlist.status') }}
              <span class="col-resize-handle" @pointerdown="startResize(1, $event)" />
            </span>
            <span class="relative min-w-0 truncate pr-3">
              {{ t('watchlist.map') }}
              <span class="col-resize-handle" @pointerdown="startResize(2, $event)" />
            </span>
            <span class="relative min-w-0 truncate pr-3">
              {{ t('watchlist.server') }}
              <span class="col-resize-handle" @pointerdown="startResize(3, $event)" />
            </span>
            <span class="relative min-w-0 truncate pr-3">
              {{ t('watchlist.duration') }}
              <span class="col-resize-handle" @pointerdown="startResize(4, $event)" />
            </span>
            <span class="relative text-right pr-3">
              {{ t('watchlist.actions') }}
              <span class="col-resize-handle" @pointerdown="startResize(5, $event)" />
            </span>
            <span />
          </div>
          <div class="min-h-0">
            <VirtualList :items="displayRows" :item-height="44">
              <template #default="{ item }">
                <div
                  v-if="item.kind === 'group'"
                  class="flex h-full items-center gap-2 border-b px-3 text-[11px]"
                  :class="{
                    'border-[var(--amber-line)] bg-[var(--amber-soft)] text-[var(--amber)]': item.tone === 'star',
                    'border-[var(--cyan-line)] bg-[var(--cyan-soft)] text-[var(--cyan)]': item.tone === 'server',
                    'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]': item.tone === 'offline',
                    'border-[var(--border-subtle)] bg-[var(--bg-soft)] text-[var(--text-muted)]': item.tone === 'unknown'
                  }"
                >
                  <Star v-if="item.tone === 'star'" :size="13" :fill="'currentColor'" />
                  <Server v-else-if="item.tone === 'server'" :size="13" />
                  <Moon v-else-if="item.tone === 'offline'" :size="13" />
                  <CircleHelp v-else :size="13" />
                  <span class="min-w-0 flex-1 truncate font-semibold">
                    {{ item.title }}
                    <span v-if="item.subtitle" class="ml-1.5 text-[10px] font-normal text-[var(--text-muted)]">
                      {{ item.subtitle }}
                    </span>
                  </span>
                  <span class="rounded bg-black/15 px-1.5 py-0.5 text-[10px]">
                    <template v-if="item.tone === 'offline'">{{ t('status.offline') }}</template>
                    <template v-else-if="item.tone === 'unknown'">{{ t('status.unknown') }}</template>
                    <template v-else>
                      {{ item.tone === 'star' ? t('watchlist.starred') : t('watchlist.serverGroup') }} · {{ item.count }}
                    </template>
                  </span>
                </div>
                <div
                  v-else
                  class="grid h-full items-center border-b border-[var(--border-subtle)] px-3 text-[11px]"
                  :style="{ gridTemplateColumns: gridTemplate }"
                >
                  <div class="flex min-w-0 items-center gap-2" :class="{ 'pl-5': item.nested }">
                    <TeeAvatar :skin="skinFor(item.player.name)" :size="16" />
                    <span class="min-w-0">
                      <RouterLink
                        :to="`/players/${encodeURIComponent(item.player.name)}`"
                        class="player-name block truncate hover:text-[var(--accent-strong)]"
                        :title="item.player.note || undefined"
                      >
                        {{ item.player.name }}
                      </RouterLink>
                      <span class="block truncate text-[10px] text-[var(--text-muted)]">
                        <template v-if="item.player.clan">[{{ item.player.clan }}] </template>{{ item.player.category || '—' }}
                      </span>
                    </span>
                  </div>
                  <span class="min-w-0">
                    <span
                      class="inline-block rounded px-1.5 py-0.5 text-[10px]"
                      :class="stateBadgeClass(item.state)"
                      :data-testid="`watchlist-state-${item.player.id}`"
                    >
                      {{ stateLabel(item.state) }}
                    </span>
                  </span>
                  <span class="min-w-0 truncate">
                    <RouterLink
                      v-if="item.mapName"
                      :to="`/maps/${encodeURIComponent(item.mapName)}`"
                      class="block truncate hover:text-[var(--accent-strong)]"
                      :title="item.mapName"
                    >
                      {{ item.mapName }}
                    </RouterLink>
                    <span v-else class="text-[var(--text-muted)]">—</span>
                  </span>
                  <span class="min-w-0 truncate text-[var(--text-secondary)]" :title="item.serverName || undefined">
                    {{ item.serverName || '—' }}
                  </span>
                  <span class="min-w-0 truncate tabular-nums text-[var(--text-secondary)]">
                    {{ durationLabel(item) }}
                  </span>
                  <div class="flex justify-end gap-1">
                    <button
                      type="button"
                      class="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                      :class="item.player.starred ? 'text-[var(--amber)]' : 'text-[var(--text-muted)]'"
                      :title="t('watchlist.starGroup')"
                      @click="toggleStar(item.player)"
                    >
                      <Star :size="12" :fill="item.player.starred ? 'currentColor' : 'none'" />
                    </button>
                    <span :title="item.player.enabled ? t('watchlist.enabledOn') : t('watchlist.enabledOff')">
                      <AppSwitch
                        :model-value="item.player.enabled"
                        :disabled="watchlist.mutationPending"
                        @update:model-value="toggleEnabled(item.player)"
                      />
                    </span>
                    <button type="button" class="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" @click="openEdit(item.player)">
                      <Pencil :size="12" />
                    </button>
                    <button type="button" class="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]" @click="remove(item.player)">
                      <Trash2 :size="12" />
                    </button>
                  </div>
                  <span />
                </div>
              </template>
            </VirtualList>
          </div>
        </div>
      </PageState>
    </section>

    <AppDialog v-model="dialogOpen" :title="t('watchlist.formTitle')">
      <form class="space-y-3" @submit.prevent="save">
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('watchlist.name') }}</span>
          <input v-model.trim="form.name" class="input-control w-full" :placeholder="t('watchlist.inputName')" required />
        </label>
        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('watchlist.clan') }}</span>
            <input v-model.trim="form.clan" class="input-control w-full" />
          </label>
          <label class="block">
            <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('watchlist.category') }}</span>
            <input v-model.trim="form.category" class="input-control w-full" :placeholder="t('watchlist.categoryPlaceholder')" />
          </label>
        </div>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('watchlist.note') }}</span>
          <textarea v-model.trim="form.note" class="input-control min-h-20 w-full py-2" :placeholder="t('watchlist.notePlaceholder')" />
        </label>
        <div class="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <AppSwitch v-model="form.enabled" />
          {{ t('watchlist.enabled') }}
        </div>
        <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-md bg-[var(--bg-elevated)] p-3">
          <div class="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <AppSwitch v-model="form.starred" />
            {{ t('watchlist.starred') }}
          </div>
          <input
            v-model.trim="form.starGroup"
            class="input-control w-full"
            :disabled="!form.starred"
            :placeholder="t('watchlist.defaultStarGroup')"
          />
        </div>
        <div class="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button type="button" class="toolbar-button" @click="dialogOpen = false">{{ t('app.cancel') }}</button>
          <button type="submit" class="toolbar-button toolbar-button-primary" :disabled="watchlist.mutationPending">
            {{ t('app.save') }}
          </button>
        </div>
      </form>
    </AppDialog>

    <AppConfirm
      v-model="confirmOpen"
      :title="t('app.delete')"
      :message="t('watchlist.confirmDelete')"
      @confirm="removeConfirmed"
    />
  </div>
</template>

<script setup lang="ts">
import type { PresenceMatch, PresenceState, WatchPlayer, WatchlistMode } from '@shared/contracts'
import { CircleHelp, Files, Import, Moon, Pencil, Plus, Server, Star, Trash2, TriangleAlert } from 'lucide-vue-next'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppDialog from '@/components/common/AppDialog.vue'
import AppConfirm from '@/components/common/AppConfirm.vue'
import PageState from '@/components/common/PageState.vue'
import VirtualList from '@/components/common/VirtualList.vue'
import TeeAvatar from '@/components/player/TeeAvatar.vue'
import AppSwitch from '@/components/ui/AppSwitch.vue'
import { useColumnResize } from '@/composables/useColumnResize'
import { useDataStore } from '@/stores/data'
import { useWatchlistStore } from '@/stores/watchlist'
import { formatOnlineDuration } from '@/utils/format'
import {
  buildWatchlistRows,
  type WatchlistPlayerRow
} from '@/utils/watchlist-groups'

const { t } = useI18n()
const data = useDataStore()
const watchlist = useWatchlistStore()
const dialogOpen = ref(false)
const confirmOpen = ref(false)
const editing = ref<WatchPlayer | null>(null)
const pendingRemoval = ref<WatchPlayer | null>(null)
const { gridTemplate, startResize } = useColumnResize({
  storageKey: 'ddnetx:cols:watchlist',
  defaults: [240, 88, 170, 220, 96, 96]
})
const form = reactive({
  name: '',
  clan: '',
  category: '',
  note: '',
  enabled: true,
  starred: false,
  starGroup: ''
})
const displayRows = computed(() =>
  buildWatchlistRows(watchlist.players, data.presence, {
    defaultStarGroupLabel: t('watchlist.defaultStarGroup'),
    offlineGroupLabel: (count) => t('watchlist.offlineGroup', { n: count }),
    unknownGroupLabel: (count) => t('watchlist.unknownGroup', { n: count })
  })
)

/** 顶部统计：只数关注列表里的玩家，不用 onlineWatched（后者可能含已取消关注的旧条目）。 */
const onlineCount = computed(
  () => displayRows.value.filter((row) => row.kind === 'player' && row.state === 'online').length
)

const STATE_BADGE_CLASS: Record<PresenceState, string> = {
  online: 'bg-[var(--success-soft)] text-[var(--success)]',
  offline: 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
  unknown: 'bg-[var(--amber-soft)] text-[var(--amber)]'
}

function stateLabel(state: PresenceState): string {
  if (state === 'online') {
    return t('status.online')
  }
  return state === 'offline' ? t('status.offline') : t('status.unknown')
}

function stateBadgeClass(state: PresenceState): string {
  return STATE_BADGE_CLASS[state]
}

/** 在线时长只对在线行有意义；离线/未知必须显示 '—'，不能沿用旧时间。 */
function durationLabel(row: WatchlistPlayerRow): string {
  if (row.state !== 'online') {
    return '—'
  }
  return formatOnlineDuration(row.onlineSince)
}

/**
 * 玩家行头像：优先用关注快照里的皮肤，没有就用默认 Tee。
 *
 * 先建一次「规范化名 → 皮肤」的索引，避免每一行都扫一遍 presence.watched
 * （行数上百时是 O(n²)，而且每次重渲染都会重算）。
 */
const skinByName = computed(() => {
  const index = new Map<string, PresenceMatch['skin']>()
  for (const item of data.presence?.watched ?? []) {
    index.set(item.name.trim().toLocaleLowerCase(), item.matches[0]?.skin ?? null)
  }
  return index
})

function skinFor(playerName: string): PresenceMatch['skin'] {
  return skinByName.value.get(playerName.trim().toLocaleLowerCase()) ?? null
}

function resetForm(): void {
  form.name = ''
  form.clan = ''
  form.category = ''
  form.note = ''
  form.enabled = true
  form.starred = false
  form.starGroup = ''
}

function openCreate(): void {
  editing.value = null
  resetForm()
  dialogOpen.value = true
}

function openEdit(player: WatchPlayer): void {
  editing.value = player
  form.name = player.name
  form.clan = player.clan
  form.category = player.category
  form.note = player.note
  form.enabled = player.enabled
  form.starred = player.starred
  form.starGroup = player.starGroup
  dialogOpen.value = true
}

async function save(): Promise<void> {
  if (!form.name) {
    return
  }
  const success = editing.value
    ? await watchlist.updatePlayer(editing.value.id, { ...form })
    : await watchlist.addPlayer({ ...form })
  if (success) {
    dialogOpen.value = false
  }
}

function remove(player: WatchPlayer): void {
  pendingRemoval.value = player
  confirmOpen.value = true
}

async function removeConfirmed(): Promise<void> {
  const player = pendingRemoval.value
  pendingRemoval.value = null
  if (!player) {
    return
  }
  await watchlist.removePlayer(player.id)
}

async function toggleStar(player: WatchPlayer): Promise<void> {
  await watchlist.updatePlayer(player.id, {
    starred: !player.starred,
    starGroup: player.starGroup
  })
}

async function toggleEnabled(player: WatchPlayer): Promise<void> {
  await watchlist.updatePlayer(player.id, { enabled: !player.enabled })
}

function handleModeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value as WatchlistMode
  void watchlist.setMode(value)
}

onMounted(() => {
  if (watchlist.players.length === 0) {
    void watchlist.fetchPlayers()
  }
})
</script>
