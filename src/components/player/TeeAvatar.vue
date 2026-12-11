<template>
  <canvas
    ref="canvasElement"
    class="shrink-0"
    role="img"
    :aria-label="t('player.teeAvatarAlt')"
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderTeeAvatar, type TeeSkin } from '@/utils/tee-canvas'

const props = withDefaults(
  defineProps<{
    skin?: TeeSkin | null
    size?: number
  }>(),
  {
    skin: null,
    size: 18
  }
)

const { t } = useI18n()
const canvasElement = ref<HTMLCanvasElement | null>(null)

async function render(): Promise<void> {
  const element = canvasElement.value
  if (!element) {
    return
  }
  const avatar = await renderTeeAvatar(props.skin, props.size, {
    emote: 0,
    padding: 1
  })
  const context = element.getContext('2d')
  if (!context) {
    return
  }
  element.width = avatar.width
  element.height = avatar.height
  context.clearRect(0, 0, avatar.width, avatar.height)
  context.drawImage(avatar, 0, 0)
}

onMounted(render)
watch(() => props.skin, render, { deep: true })
</script>
