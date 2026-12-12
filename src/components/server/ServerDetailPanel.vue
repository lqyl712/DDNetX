<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex items-start gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
      <div class="min-w-0 flex-1">
        <div class="truncate text-[15px] font-semibold">{{ server.name }}</div>
        <button
          type="button"
          class="mt-1 flex max-w-full items-center gap-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--accent-strong)]"
          :title="t('serverDetail.copyAddress')"
          data-testid="server-detail-address"
          @click="copyAddress"
        >
          <span class="truncate">{{ server.address }}</span>
          <Copy :size="11" class="shrink-0" />
          <span v-if="copied" class="shrink-0 text-[var(--success)]">{{ t('serverDetail.copied') }}</span>
        </button>
      </div>
      <slot name="actions" />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="grid grid-cols-3 gap-2">
        <div class="rounded-md bg-[var(--bg-elevated)] p-2">
          <div class="text-[10px] text-[var(--text-muted)]">{{ t('serverDetail.players') }}</div>
          <div class="mt-1 text-[15px] text-[var(--success)]">
            {{ server.playerCount }}<span class="text-[11px] text-[var(--text-muted)]">/{{ server.maxPlayers }}</span>
          </div>
        </div>
        <div class="rounded-md bg-[var(--bg-elevated)] p-2">
          <div class="text-[10px] text-[var(--text-muted)]">{{ t('serverDetail.ping') }}</div>
          <div class="mt-1 truncate text-[15px] tabular-nums" :class="pingClass" data-testid="server-detail-ping">
            {{ pingLabel }}
          </div>
        </div>
        <div class="rounded-md bg-[var(--bg-elevated)] p-2">
          <div class="text-[10px] text-[var(--text-muted)]">{{ t('serverDetail.location') }}</div>
          <div class="mt-1 truncate text-[13px]">{{ formatLocationLabel(server.location) }}</div>
        </div>
      </div>

      <dl class="mt-3 space-y-2 text-[11px]">
        <div class="flex justify-between gap-3">
          <dt class="shrink-0 text-[var(--text-muted)]">{{ t('serverDetail.map') }}</dt>
          <dd class="min-w-0 truncate text-right">
            <RouterLink
              v-if="server.map"
              :to="`/maps/${encodeURIComponent(server.map)}`"
              class="hover:text-[var(--accent-strong)]"
              data-testid="server-detail-map"
            >
              {{ server.map }}
            </RouterLink>
            <span v-else>—</span>
          </dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="shrink-0 text-[var(--text-muted)]">{{ t('serverDetail.mode') }}</dt>
          <dd class="min-w-0 truncate text-right">{{ server.gameType || '—' }}</dd>
        </div>
        <div class="flex justify-between gap-3">
          <dt class="shrink-0 text-[var(--text-muted)]">{{ t('serverDetail.version') }}</dt>
          <dd class="min-w-0 truncate text-right">{{ server.version || '—' }}</dd>
        </div>
      </dl>

      <div class="mt-3 flex gap-2">
        <select v-model="preferred" class="input-control flex-1">
          <option value="auto">{{ t('servers.auto') }}</option>
          <option value="ddnet">{{ t('servers.ddnet') }}</option>
          <option value="steam">{{ t('servers.steam') }}</option>
        </select>
        <button
          type="button"
          class="toolbar-button toolbar-button-primary"
          :disabled="joining"
          data-testid="server-detail-join"
          @click="join"
        >
          <ExternalLink :size="13" />
          {{ t('serverDetail.join') }}
        </button>
      </div>

      <p v-if="joinError" class="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
        <TriangleAlert :size="13" />
        {{ joinError }}
      </p>

      <div class="mt-4 border-t border-[var(--border-subtle)] pt-3">
        <div class="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">
          {{ t('serverDetail.clients') }}
          <span class="ml-1 font-normal text-[var(--text-muted)]">{{ server.clients.length }}</span>
        </div>
        <div
          v-if="server.clients.length === 0"
          class="py-4 text-center text-[11px] text-[var(--text-muted)]"
        >
          {{ t('serverDetail.noClients') }}
        </div>
        <div v-else class="space-y-1">
          <RouterLink
            v-for="client in server.clients"
            :key="`${client.name}:${client.team}`"
            :to="`/players/${encodeURIComponent(client.name)}`"
            class="flex items-center gap-2 rounded-md bg-[var(--bg-elevated)] px-2 py-1.5 text-[11px] hover:bg-[var(--bg-hover)]"
          >
            <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="client.afk ? 'bg-[var(--amber)]' : 'bg-[var(--success)]'" />
            <span class="player-name min-w-0 flex-1 truncate">
              {{ client.clan ? `[${client.clan}] ` : '' }}{{ client.name }}
            </span>
            <span class="shrink-0 text-[var(--text-muted)]">
              {{ formatClientScore(client.score, server.clientScoreKind) }}
            </span>
          </RouterLink>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ServerInfo } from '@shared/contracts'
import { Copy, ExternalLink, TriangleAlert } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getErrorMessage } from '@/api/client'
import { useAppStore } from '@/stores/app'
import { useDataStore } from '@/stores/data'
import { formatClientScore, formatLocationLabel } from '@/utils/format'

const props = defineProps<{ server: ServerInfo }>()

const { t } = useI18n()
const app = useAppStore()
const data = useDataStore()

const preferred = ref<'ddnet' | 'steam' | 'auto'>(app.settings?.joinPreferred ?? 'auto')
watch(
  () => app.settings?.joinPreferred,
  (value) => {
    preferred.value = value ?? 'auto'
  }
)

const joining = ref(false)
const joinError = ref('')

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined

const pingLabel = computed(() => {
  const ping = data.pingFor(props.server.address)
  if (ping === undefined) {
    return t('servers.pingProbing')
  }
  return ping === null ? '—' : `${ping} ms`
})

const pingClass = computed(() => {
  const ping = data.pingFor(props.server.address)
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
})

/**
 * 复制地址到剪贴板。
 *
 * 渲染进程不允许直接访问系统剪贴板模块，这里用浏览器 Clipboard API；
 * 它不属于「网络/文件」约束范围（不碰 node:fs / fetch）。
 */
async function copyAddress(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.server.address)
    copied.value = true
    if (copyTimer) {
      clearTimeout(copyTimer)
    }
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch (cause) {
    app.addLog('warning', getErrorMessage(cause))
  }
}

async function join(): Promise<void> {
  joining.value = true
  joinError.value = ''
  try {
    await data.joinServer(props.server, preferred.value)
  } catch (cause) {
    joinError.value = getErrorMessage(cause)
  } finally {
    joining.value = false
  }
}

onBeforeUnmount(() => {
  if (copyTimer) {
    clearTimeout(copyTimer)
  }
})
</script>
