<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.notifications') }}</h2>
      <div class="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        <AppSwitch v-model="form.notifications.enabled" :label="t('settings.notificationEnabled')" />
        <AppSwitch v-model="form.notifications.online" :label="t('settings.onlineNotify')" :disabled="!form.notifications.enabled" />
        <AppSwitch v-model="form.notifications.offline" :label="t('settings.offlineNotify')" :disabled="!form.notifications.enabled" />
        <AppSwitch v-model="form.notifications.serverChange" :label="t('settings.serverChangeNotify')" :disabled="!form.notifications.enabled" />
        <AppSwitch v-model="form.notifications.milestones" :label="t('settings.milestoneNotify')" :disabled="!form.notifications.enabled" />
        <AppSwitch v-model="form.notifications.finishes" :label="t('settings.finishNotify')" :disabled="!form.notifications.enabled" />
      </div>
      <div class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[auto_170px_170px]">
        <AppSwitch v-model="form.notifications.quietHoursEnabled" :label="t('settings.quietHours')" />
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.quietStart') }}</span>
          <input v-model="form.notifications.quietHoursStart" class="input-control w-full" type="time" :disabled="!form.notifications.quietHoursEnabled" />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.quietEnd') }}</span>
          <input v-model="form.notifications.quietHoursEnd" class="input-control w-full" type="time" :disabled="!form.notifications.quietHoursEnabled" />
        </label>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useSettingsForm } from '@/components/settings/types'
import AppSwitch from '@/components/ui/AppSwitch.vue'

const { t } = useI18n()
const form = useSettingsForm()
</script>
