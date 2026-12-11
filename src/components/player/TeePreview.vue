<template>
  <div class="flex flex-col items-center gap-2">
    <canvas ref="canvasElement" class="h-28 w-28" role="img" :aria-label="t('player.teeAvatarAlt')" />
    <div class="text-[11px] text-[var(--text-muted)]">{{ skinName }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderTeeAvatar, type TeeSkin } from '@/utils/tee-canvas'

const props = withDefaults(
  defineProps<{
    skin: TeeSkin | null
  }>(),
  {
    skin: null
  }
)

const { t } = useI18n()
const canvasElement = ref<HTMLCanvasElement | null>(null)
const skinName = computed(() => props.skin?.name || t('app.unknown'))

async function render(): Promise<void> {
  if (!canvasElement.value) {
    return
  }
  const avatar = await renderTeeAvatar(props.skin, 112, {
    emote: 0,
    padding: 12
  })
  const context = canvasElement.value.getContext('2d')
  if (!context) {
    return
  }
  canvasElement.value.width = avatar.width
  canvasElement.value.height = avatar.height
  context.clearRect(0, 0, avatar.width, avatar.height)
  context.drawImage(avatar, 0, 0)
}

onMounted(render)
watch(() => props.skin, render, { deep: true })
</script>
