<template>
  <div v-if="variant === 'bar'" class="flex items-center gap-2 text-[11px]">
    <span class="w-12 text-[var(--text-muted)]">{{ label }}</span>
    <span class="min-w-0 flex-1 text-right text-[var(--cyan)]">{{ displayValue }}</span>
    <span class="w-16 text-right text-[var(--text-muted)]">{{ rankLabel }}</span>
  </div>
  <div v-else class="rounded-md bg-[var(--bg-elevated)] p-2.5" :class="{ 'border border-[var(--border-subtle)]': bordered }">
    <div class="text-[10px] text-[var(--text-muted)]">{{ label }}</div>
    <div class="mt-1 truncate text-[15px] font-semibold" :class="valueClass">{{ displayValue }}</div>
    <div v-if="hasRank" class="mt-0.5 text-[10px] text-[var(--accent-strong)]">{{ rankLabel }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { formatRank } from '@/utils/format'

const props = withDefaults(
  defineProps<{
    label: string
    value: string | number
    accent?: 'default' | 'blue' | 'green'
    rank?: number | null
    unit?: string
    variant?: 'tile' | 'bar'
    bordered?: boolean
  }>(),
  {
    accent: 'default',
    rank: null,
    unit: '',
    variant: 'tile',
    bordered: false
  }
)

const displayValue = computed(() => `${props.value}${props.unit}`)
const hasRank = computed(() => props.rank !== null && props.rank !== undefined)
const rankLabel = computed(() => formatRank(props.rank))
const valueClass = computed(() => {
  if (props.accent === 'blue') {
    return 'text-[var(--accent-strong)]'
  }
  if (props.accent === 'green') {
    return 'text-[var(--success)]'
  }
  return 'text-[var(--text-primary)]'
})
</script>
