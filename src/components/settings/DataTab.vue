<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.watchlistMode') }}</h2>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.watchlistMode') }}</span>
          <select v-model="form.watchlistMode" class="input-control w-full">
            <option value="independent">{{ t('watchlist.independent') }}</option>
            <option value="config">{{ t('watchlist.config') }}</option>
          </select>
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.dataSource') }}</span>
          <select v-model="form.dataSourceMode" class="input-control w-full">
            <option value="auto">{{ t('settings.auto') }}</option>
            <option value="official">{{ t('settings.official') }}</option>
            <option value="mirror">{{ t('settings.mirror') }}</option>
            <option value="offline">{{ t('settings.offline') }}</option>
          </select>
        </label>
        <AppSwitch v-model="form.fullPlayerIndexEnabled" :label="t('settings.fullIndex')" />
      </div>
    </section>

    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.refresh') }}</h2>
      <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
        <NumberField v-model="form.serverRefreshSeconds" :label="t('settings.serverRefresh')" :min="30" />
        <NumberField v-model="form.playerRefreshSeconds" :label="t('settings.playerRefresh')" :min="30" />
        <NumberField v-model="form.mapRefreshSeconds" :label="t('settings.mapRefresh')" :min="60" />
        <NumberField v-model="form.rankRefreshSeconds" :label="t('settings.rankRefresh')" :min="60" />
      </div>
    </section>

    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.chatRetention') }}</h2>
      <div class="max-w-xs">
        <NumberField v-model="form.chatRetentionDays" :label="t('settings.chatRetention')" :min="1" :max="90" />
      </div>
      <p class="mt-2 max-w-xl text-[11px] leading-5 text-[var(--text-muted)]">{{ t('settings.chatRetentionHint') }}</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import NumberField from '@/components/settings/NumberField.vue'
import { useSettingsForm } from '@/components/settings/types'
import AppSwitch from '@/components/ui/AppSwitch.vue'

const { t } = useI18n()
const form = useSettingsForm()
</script>
