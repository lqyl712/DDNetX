<template>
  <AppDialog v-model="open" :title="title">
    <p class="text-[12px] leading-5 text-[var(--text-secondary)]">{{ message }}</p>
    <div class="mt-4 flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
      <button type="button" class="toolbar-button" @click="open = false">
        {{ cancelLabel || t('app.cancel') }}
      </button>
      <button type="button" class="toolbar-button toolbar-button-danger" @click="confirm">
        {{ confirmLabel || t('app.confirm') }}
      </button>
    </div>
  </AppDialog>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppDialog from '@/components/common/AppDialog.vue'

withDefaults(
  defineProps<{
    title: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
  }>(),
  {
    confirmLabel: '',
    cancelLabel: ''
  }
)

const emit = defineEmits<{ confirm: [] }>()
const open = defineModel<boolean>({ default: false })
const { t } = useI18n()

function confirm(): void {
  open.value = false
  emit('confirm')
}
</script>
