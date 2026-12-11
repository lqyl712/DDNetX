<template>
  <footer class="flex h-[var(--statusbar-height)] shrink-0 items-center gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-titlebar)] px-3 text-[10px] text-[var(--text-muted)]">
    <span class="flex items-center gap-1.5">
      <span
        class="h-1.5 w-1.5 rounded-full"
        :class="app.apiAvailable ? 'bg-[var(--success)]' : 'bg-[var(--amber)]'"
      />
      {{ app.apiAvailable ? t('status.ready') : t('status.degraded') }}
    </span>
    <span class="h-3 w-px bg-[var(--border-subtle)]" />
    <span>{{ t('status.source') }}: {{ formatSourceLabel(app.dataSource) }}</span>
    <span class="h-3 w-px bg-[var(--border-subtle)]" />
    <span>{{ t('status.database') }}: {{ app.databaseReady ? t('status.ready') : t('status.degraded') }}</span>
    <span class="ml-auto">v{{ app.bootstrapData?.version ?? '—' }}</span>
    <span class="h-3 w-px bg-[var(--border-subtle)]" />
    <span class="tabular-nums">{{ currentTime }}</span>
  </footer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAppStore } from '@/stores/app'
import { formatSourceLabel } from '@/utils/format'

const { t } = useI18n()
const app = useAppStore()

const now = ref(new Date())
let timer: ReturnType<typeof setInterval> | undefined

const pad = (value: number): string => String(value).padStart(2, '0')
// 使用本地时间的 24 小时制，避免受系统区域设置影响。
const currentTime = computed(
  () => `${pad(now.value.getHours())}:${pad(now.value.getMinutes())}:${pad(now.value.getSeconds())}`
)

onMounted(() => {
  timer = setInterval(() => {
    now.value = new Date()
  }, 1000)
})

onBeforeUnmount(() => {
  if (timer !== undefined) {
    clearInterval(timer)
  }
})
</script>
