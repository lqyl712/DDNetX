<template>
  <header
    data-testid="titlebar"
    class="titlebar-drag flex h-[var(--titlebar-height)] shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-titlebar)] pl-3"
  >
    <div class="flex min-w-0 items-center gap-2">
      <img :src="logoUrl" alt="DDNetX" class="h-5 w-5 shrink-0 rounded-md object-contain" />
      <span class="truncate text-[13px] font-semibold tracking-[0]">DDNetX</span>
      <span class="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
        v{{ version }}
      </span>
    </div>

    <div class="titlebar-no-drag ml-auto flex h-full items-stretch">
      <button
        class="titlebar-no-drag flex h-full w-11 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        type="button"
        :title="t('nav.context')"
        @click="ui.toggleContextPanel"
      >
        <PanelRight :size="15" />
      </button>
      <button
        class="titlebar-no-drag flex h-full w-11 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        type="button"
        :title="t('nav.collapse')"
        @click="minimize"
      >
        <Minus :size="15" />
      </button>
      <button
        class="titlebar-no-drag flex h-full w-11 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        type="button"
        :title="t('app.maximize')"
        @click="maximize"
      >
        <Square :size="13" />
      </button>
      <button
        class="titlebar-no-drag flex h-full w-12 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--danger-contrast)] hover:text-white"
        type="button"
        :title="t('app.close')"
        @click="close"
      >
        <X :size="15" />
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
import { Minus, PanelRight, Square, X } from 'lucide-vue-next'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { getDdnetxApi } from '@/api/client'
import logoUrl from '@/assets/logo.png'
import { useAppStore } from '@/stores/app'
import { useUiStore } from '@/stores/ui'

const { t } = useI18n()
const app = useAppStore()
const ui = useUiStore()
const version = computed(() => app.bootstrapData?.version ?? '—')

function invoke(action: 'minimize' | 'maximize' | 'close'): void {
  const api = getDdnetxApi()
  if (!api) {
    return
  }
  void api.app[action]()
}

function minimize(): void {
  invoke('minimize')
}

function maximize(): void {
  invoke('maximize')
}

function close(): void {
  invoke('close')
}
</script>
