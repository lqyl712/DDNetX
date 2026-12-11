<template>
  <div v-if="loading" class="flex h-full min-h-40 flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
    <LoaderCircle :size="22" class="animate-spin text-[var(--accent)]" />
    <span class="text-[12px]">{{ loadingText || t('state.loading') }}</span>
  </div>
  <div v-else-if="error && !hasData" class="flex h-full min-h-40 flex-col items-center justify-center gap-3 px-6 text-center">
    <AlertTriangle :size="22" class="text-[var(--danger)]" />
    <div class="max-w-md text-[12px] leading-5 text-[var(--text-secondary)]">{{ error }}</div>
    <button v-if="retry" type="button" class="toolbar-button" @click="retry">
      <RotateCw :size="13" />
      {{ t('state.retry') }}
    </button>
  </div>
  <div v-else-if="empty" class="flex h-full min-h-40 flex-col items-center justify-center gap-3 px-6 text-center text-[var(--text-muted)]">
    <slot name="empty">
      <Inbox :size="22" />
      <span class="text-[12px]">{{ emptyText || t('state.empty') }}</span>
    </slot>
  </div>
  <template v-else>
    <div
      v-if="error"
      class="mb-3 flex items-center gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-[11px] text-[var(--amber)]"
    >
      <AlertTriangle :size="14" />
      <span class="min-w-0 flex-1">{{ error }}</span>
      <button v-if="retry" type="button" class="underline underline-offset-2" @click="retry">
        {{ t('state.retry') }}
      </button>
    </div>
    <slot />
  </template>
</template>

<script setup lang="ts">
import { AlertTriangle, Inbox, LoaderCircle, RotateCw } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

withDefaults(
  defineProps<{
    loading?: boolean
    error?: string
    empty?: boolean
    hasData?: boolean
    loadingText?: string
    emptyText?: string
    retry?: () => void
  }>(),
  {
    loading: false,
    error: '',
    empty: false,
    hasData: false,
    loadingText: '',
    emptyText: '',
    retry: undefined
  }
)

const { t } = useI18n()
</script>
