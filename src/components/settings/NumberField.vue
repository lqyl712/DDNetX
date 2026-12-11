<template>
  <label class="block">
    <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ label }}</span>
    <input
      class="input-control w-full"
      type="number"
      :min="min"
      :max="max"
      :value="modelValue"
      @input="onInput"
    />
  </label>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    modelValue: number
    label: string
    min?: number
    max?: number
  }>(),
  {
    min: 5
  }
)

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

function onInput(event: Event): void {
  emit('update:modelValue', Number((event.target as HTMLInputElement).value))
}
</script>
