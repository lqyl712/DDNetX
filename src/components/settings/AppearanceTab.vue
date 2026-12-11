<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.tabs.appearance') }}</h2>
      <label class="block max-w-xs">
        <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.theme') }}</span>
        <select v-model="form.theme" class="input-control w-full">
          <option value="light">{{ t('settings.themeLight') }}</option>
          <option value="dark">{{ t('settings.themeDark') }}</option>
          <option value="system">{{ t('settings.themeSystem') }}</option>
        </select>
      </label>
    </section>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useSettingsForm } from '@/components/settings/types'

const { t } = useI18n()
const form = useSettingsForm()
</script>
