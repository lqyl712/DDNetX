<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.about') }}</h2>
      <dl class="grid grid-cols-1 gap-2 text-[11px] md:grid-cols-2">
        <div class="flex min-w-0 gap-3">
          <dt class="w-24 shrink-0 text-[var(--text-muted)]">{{ t('settings.version') }}</dt>
          <dd class="flex min-w-0 items-center gap-2">
            <span class="truncate">{{ app.bootstrapData?.version ?? '—' }}</span>
            <button
              v-if="updater.releaseUrl"
              type="button"
              class="inline-flex shrink-0 items-center gap-1 text-[10px] text-[var(--accent-strong)] hover:underline"
              data-testid="about-release-page"
              @click="openExternal(updater.releaseUrl)"
            >
              <ExternalLink :size="10" />
              {{ t('updater.releasePage') }}
            </button>
          </dd>
        </div>
        <div class="flex gap-3">
          <dt class="w-24 text-[var(--text-muted)]">{{ t('status.platform') }}</dt>
          <dd>{{ app.bootstrapData?.platform ?? '—' }}</dd>
        </div>
        <div class="flex min-w-0 gap-3">
          <dt class="w-24 shrink-0 text-[var(--text-muted)]">{{ t('settings.configPath') }}</dt>
          <dd class="truncate">{{ app.bootstrapData?.configPath ?? '—' }}</dd>
        </div>
        <div class="flex min-w-0 gap-3">
          <dt class="w-24 shrink-0 text-[var(--text-muted)]">{{ t('settings.userDataPath') }}</dt>
          <dd class="truncate">{{ app.bootstrapData?.userDataPath ?? '—' }}</dd>
        </div>
      </dl>
      <div class="mt-3 flex flex-wrap gap-2">
        <button type="button" class="toolbar-button" @click="openExternal('https://github.com/lqyl712/DDNetX')">
          <ExternalLink :size="13" />
          {{ t('settings.projectHome') }}
        </button>
        <button type="button" class="toolbar-button" @click="openExternal('https://ddnet.org')">
          <Globe :size="13" />
          {{ t('settings.ddnetHome') }}
        </button>
      </div>
    </section>

    <section class="panel p-4">
      <div class="mb-3 flex items-center justify-between gap-2">
        <h2 class="text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('updater.title') }}</h2>
        <span class="text-[11px]" :class="statusClass">{{ statusLabel }}</span>
      </div>

      <p class="mb-3 text-[11px] text-[var(--text-muted)]">
        {{ t('updater.currentVersion', { version: updater.state.currentVersion || '—' }) }}
        <template v-if="updater.state.checkedAt">
          · {{ t('updater.lastChecked', { time: formatTime(updater.state.checkedAt) }) }}
        </template>
      </p>

      <div v-if="updater.downloading" class="mb-3">
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-soft)]">
          <div
            class="h-full rounded-full bg-[var(--accent)] transition-all"
            :style="{ width: `${updater.state.progress}%` }"
          />
        </div>
        <p class="mt-1 text-[11px] text-[var(--text-muted)]">
          {{ t('updater.downloading', { percent: updater.state.progress, size: formatSize(updater.state.transferred) }) }}
        </p>
      </div>

      <div v-if="updater.state.latest && updater.hasUpdate" class="mb-3 space-y-2">
        <p class="text-[12px] font-medium text-[var(--text-primary)]">
          {{ t('updater.newVersion', { version: updater.latestVersion }) }}
        </p>
        <pre
          v-if="updater.notes"
          class="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--bg-soft)] p-2 text-[11px] leading-5 text-[var(--text-secondary)]"
        >{{ updater.notes }}</pre>
      </div>

      <div
        v-if="updater.state.error"
        class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-[var(--danger-line)] bg-[var(--danger-soft)] px-2 py-1.5"
      >
        <span class="min-w-0 flex-1 text-[11px] leading-4 text-[var(--danger)]">{{ updater.state.error }}</span>
        <button
          type="button"
          class="toolbar-button shrink-0"
          :disabled="updater.busy || updater.checking"
          data-testid="about-update-retry"
          @click="onCheck"
        >
          <RefreshCw :size="12" :class="{ 'animate-spin': updater.checking }" />
          {{ t('updater.retry') }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="toolbar-button"
          :disabled="updater.busy || updater.downloading || updater.installing"
          @click="onCheck"
        >
          <RefreshCw :size="13" :class="{ 'animate-spin': updater.checking }" />
          {{ t('updater.check') }}
        </button>

        <button
          v-if="updater.state.status === 'available' && !updater.downloading"
          type="button"
          class="toolbar-button"
          :disabled="!updater.state.canAutoUpdate"
          @click="onDownload"
        >
          <Download :size="13" />
          {{ t('updater.download') }}
        </button>

        <button
          v-if="updater.state.status === 'ready'"
          type="button"
          class="toolbar-button toolbar-button-primary"
          @click="onInstall"
        >
          <RotateCcw :size="13" />
          {{ t('updater.install') }}
        </button>

        <button
          v-if="updater.hasUpdate && updater.state.status === 'available'"
          type="button"
          class="toolbar-button"
          @click="onSkip"
        >
          {{ t('updater.skip') }}
        </button>

        <button
          v-if="updater.releaseUrl"
          type="button"
          class="toolbar-button"
          @click="openExternal(updater.releaseUrl)"
        >
          <ExternalLink :size="13" />
          {{ t('updater.releaseNotes') }}
        </button>
      </div>

      <p v-if="updater.state.installKind === 'unsupported'" class="mt-2 text-[11px] text-[var(--text-muted)]">
        {{ t('updater.unsupported') }}
      </p>
    </section>

    <section class="panel p-4">
      <label class="flex items-center justify-between gap-3 text-[12px]">
        <span>
          <span class="font-medium">{{ t('updater.autoCheck') }}</span>
          <span class="ml-2 text-[11px] text-[var(--text-muted)]">{{ t('updater.autoCheckHint') }}</span>
        </span>
        <input
          type="checkbox"
          class="size-4 accent-[var(--accent)]"
          :checked="autoUpdateEnabled"
          @change="onToggleAutoCheck(($event.target as HTMLInputElement).checked)"
        />
      </label>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { Download, ExternalLink, Globe, RefreshCw, RotateCcw } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import { useAppStore } from '@/stores/app'
import { useUpdaterStore } from '@/stores/updater'

const { t } = useI18n()
const app = useAppStore()
const updater = useUpdaterStore()

const autoUpdateEnabled = computed(() => app.settings?.autoUpdateEnabled ?? true)

const statusLabel = computed(() => {
  switch (updater.state.status) {
    case 'checking':
      return t('updater.stateChecking')
    case 'available':
      return t('updater.stateAvailable')
    case 'downloading':
      return t('updater.stateDownloading')
    case 'ready':
      return t('updater.stateReady')
    case 'installing':
      return t('updater.stateInstalling')
    case 'not-available':
      return t('updater.stateUpToDate')
    case 'error':
      return t('updater.stateError')
    default:
      return t('updater.stateIdle')
  }
})

const statusClass = computed(() => {
  if (updater.state.status === 'error') return 'text-[var(--danger)]'
  if (updater.hasUpdate || updater.state.status === 'ready') return 'text-[var(--accent)]'
  return 'text-[var(--text-muted)]'
})

const dispose = updater.installEventBridge()
onBeforeUnmount(() => dispose())

async function openExternal(url: string): Promise<void> {
  const api = getDdnetxApi()
  if (!api) {
    app.addLog('warning', t('state.bridgeExternal'))
    return
  }
  try {
    await unwrapResult(api.app.openExternal({ url }))
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function onCheck(): Promise<void> {
  try {
    await updater.check()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function onDownload(): Promise<void> {
  try {
    await updater.download()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function onInstall(): Promise<void> {
  try {
    await updater.install()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function onSkip(): Promise<void> {
  try {
    await updater.skip()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function onToggleAutoCheck(enabled: boolean): Promise<void> {
  await app.updateSettings({ autoUpdateEnabled: enabled })
}

function formatSize(bytes: number): string {
  if (!bytes) return '0 B'
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}
</script>
