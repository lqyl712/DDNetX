<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-black/65" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-50 max-h-[86vh] w-[min(92vw,560px)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div class="flex h-11 items-center border-b border-[var(--border-subtle)] px-4">
          <DialogTitle class="text-[13px] font-semibold">{{ title }}</DialogTitle>
          <DialogClose as-child>
            <button type="button" class="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
              <X :size="15" />
            </button>
          </DialogClose>
        </div>
        <div class="max-h-[calc(86vh-44px)] overflow-y-auto p-4">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { DialogClose, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { X } from 'lucide-vue-next'

defineProps<{ title: string }>()
const open = defineModel<boolean>({ default: false })
</script>
