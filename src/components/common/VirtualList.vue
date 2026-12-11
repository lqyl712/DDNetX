<template>
  <div ref="scrollElement" class="h-full min-h-0 overflow-auto">
    <div class="relative w-full" :style="{ height: `${totalSize}px` }">
      <div
        v-for="virtualRow in virtualRows"
        :key="String(virtualRow.key)"
        class="absolute left-0 top-0 w-full"
        :style="{
          height: `${virtualRow.size}px`,
          transform: `translateY(${virtualRow.start}px)`
        }"
      >
        <slot :item="getItem(virtualRow.index)" :index="virtualRow.index" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts" generic="T">
import { useVirtualizer } from '@tanstack/vue-virtual'
import { computed, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    items: T[]
    itemHeight: number
    overscan?: number
  }>(),
  {
    overscan: 8
  }
)

const scrollElement = ref<HTMLElement | null>(null)
const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.items.length,
    getScrollElement: () => scrollElement.value,
    estimateSize: () => props.itemHeight,
    overscan: props.overscan
  }))
)

const virtualRows = computed(() => virtualizer.value.getVirtualItems())
const totalSize = computed(() => virtualizer.value.getTotalSize())

function getItem(index: number): T {
  return props.items[index] as T
}
</script>
