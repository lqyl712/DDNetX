<template>
  <div class="overflow-x-auto pb-1">
    <div class="grid min-w-[760px] grid-flow-col grid-rows-7 gap-[3px]">
      <div
        v-for="day in normalizedDays"
        :key="day.date"
        class="h-3 w-3 rounded-[2px]"
        role="img"
        :aria-label="t('player.activityDayTitle', { date: day.date, hours: day.hoursPlayed.toFixed(1) })"
        :style="{ backgroundColor: color(day.hoursPlayed) }"
        :title="t('player.activityDayTitle', { date: day.date, hours: day.hoursPlayed.toFixed(1) })"
      />
    </div>
    <div class="mt-2 flex items-center justify-end gap-1 text-[10px] text-[var(--text-muted)]">
      <span>{{ t('player.activityLess') }}</span>
      <span v-for="level in 5" :key="level" class="h-2.5 w-2.5 rounded-[2px]" :style="{ backgroundColor: color(level - 1) }" />
      <span>{{ t('player.activityMore') }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ActivityDay } from '@shared/contracts'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ days: ActivityDay[] }>()

const { t } = useI18n()

const normalizedDays = computed(() => {
  const byDate = new Map(props.days.map((day) => [day.date, day]))
  const result: ActivityDay[] = []
  const today = new Date()
  for (let offset = 364; offset >= 0; offset -= 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - offset)
    const key = date.toISOString().slice(0, 10)
    result.push(byDate.get(key) ?? { date: key, hoursPlayed: 0 })
  }
  return result
})

function color(hours: number): string {
  if (hours <= 0) {
    return 'var(--bg-track)'
  }
  if (hours < 1) {
    return 'color-mix(in srgb, var(--accent) 30%, var(--bg-track))'
  }
  if (hours < 3) {
    return 'color-mix(in srgb, var(--accent) 55%, var(--bg-track))'
  }
  if (hours < 6) {
    return 'color-mix(in srgb, var(--accent) 82%, var(--bg-track))'
  }
  return 'var(--accent)'
}
</script>
