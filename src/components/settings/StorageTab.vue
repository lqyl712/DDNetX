<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.cache') }}</h2>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="toolbar-button toolbar-button-primary" @click="syncIndex">
          <DatabaseZap :size="13" />
          {{ t('settings.syncIndex') }}
        </button>
        <button type="button" class="toolbar-button" @click="confirmOpen = true">
          <Database :size="13" />
          {{ t('settings.clearIndex') }}
        </button>
        <button type="button" class="toolbar-button" @click="app.clearFrontendCache">
          <Eraser :size="13" />
          {{ t('settings.clearCache') }}
        </button>
        <button type="button" class="toolbar-button" @click="app.openUserData">
          <FolderOpen :size="13" />
          {{ t('settings.openUserData') }}
        </button>
      </div>
    </section>

    <section class="panel overflow-hidden">
      <div class="flex h-11 items-center border-b border-[var(--border-subtle)] px-4">
        <h2 class="text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.logs') }}</h2>
      </div>
      <div v-if="app.activityLog.length === 0" class="py-8 text-center text-[11px] text-[var(--text-muted)]">
        {{ t('settings.noLogs') }}
      </div>
      <div v-else class="max-h-56 overflow-y-auto">
        <div v-for="entry in app.activityLog" :key="entry.id" class="grid grid-cols-[150px_70px_minmax(0,1fr)] gap-3 border-b border-[var(--border-subtle)] px-4 py-2 text-[11px]">
          <span class="text-[var(--text-muted)]">{{ formatDateTime(entry.createdAt) }}</span>
          <span :class="logClass(entry.level)">{{ entry.level }}</span>
          <span class="truncate">{{ entry.message }}</span>
        </div>
      </div>
    </section>

    <AppConfirm
      v-model="confirmOpen"
      :title="t('settings.clearIndex')"
      :message="t('settings.clearIndexConfirm')"
      @confirm="clearIndex"
    />
  </div>
</template>

<script setup lang="ts">
import { Database, DatabaseZap, Eraser, FolderOpen } from 'lucide-vue-next'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppConfirm from '@/components/common/AppConfirm.vue'
import { getErrorMessage } from '@/api/client'
import { useAppStore, type ActivityLogEntry } from '@/stores/app'
import { formatDateTime } from '@/utils/format'

const { t } = useI18n()
const app = useAppStore()
const confirmOpen = ref(false)

async function syncIndex(): Promise<void> {
  try {
    await app.syncPlayerIndex()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

async function clearIndex(): Promise<void> {
  try {
    await app.clearPlayerIndex()
  } catch (cause) {
    app.addLog('error', getErrorMessage(cause))
  }
}

function logClass(level: ActivityLogEntry['level']): string {
  if (level === 'error') {
    return 'text-[var(--danger)]'
  }
  if (level === 'warning') {
    return 'text-[var(--amber)]'
  }
  return 'text-[var(--success)]'
}
</script>
