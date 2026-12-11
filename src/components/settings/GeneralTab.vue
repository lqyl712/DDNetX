<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.tabs.general') }}</h2>
      <div class="space-y-3">
        <AppSwitch v-model="form.startAtLogin" :label="t('settings.startAtLogin')" />
        <AppSwitch v-model="form.minimizeToTray" :label="t('settings.minimizeToTray')" />
        <label class="block max-w-xs">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.retention') }}</span>
          <input v-model.number="form.historyRetentionDays" class="input-control w-full" type="number" min="1" max="3650" />
        </label>
      </div>
    </section>

    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.shortcuts') }}</h2>
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-3 rounded-md bg-[var(--bg-elevated)] px-3 py-2 text-[11px]">
          <span class="text-[var(--text-secondary)]">{{ t('settings.shortcutToggleWindow') }}</span>
          <kbd class="shrink-0 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">Ctrl+Shift+D</kbd>
        </div>
        <div class="flex items-center justify-between gap-3 rounded-md bg-[var(--bg-elevated)] px-3 py-2 text-[11px]">
          <span class="text-[var(--text-secondary)]">{{ t('settings.shortcutRefresh') }}</span>
          <kbd class="shrink-0 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">Ctrl+Shift+R</kbd>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppSwitch from '@/components/ui/AppSwitch.vue'
import { useSettingsForm } from '@/components/settings/types'

const { t } = useI18n()
const form = useSettingsForm()
</script>
