<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label || undefined"
    :disabled="disabled"
    class="transition-colors"
    :class="[
      label
        ? 'flex min-h-10 w-full items-center gap-3 rounded-md bg-[var(--bg-elevated)] px-3 py-2 text-left'
        : 'inline-flex shrink-0 items-center',
      disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
    ]"
    @click="toggle"
  >
    <span
      class="relative block h-5 w-9 shrink-0 rounded-full border transition-colors"
      :class="
        modelValue
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-strong)] bg-[var(--bg-track)]'
      "
    >
      <span
        class="absolute left-0 top-[1px] block h-4 w-4 rounded-full bg-white shadow transition-transform"
        :class="modelValue ? 'translate-x-[17px]' : 'translate-x-[2px]'"
      />
    </span>
    <span v-if="label" class="text-[11px] text-[var(--text-secondary)]">{{ label }}</span>
  </button>
</template>

<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    label?: string
    disabled?: boolean
  }>(),
  {
    label: '',
    disabled: false
  }
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

function toggle(): void {
  emit('update:modelValue', !props.modelValue)
}
</script>
