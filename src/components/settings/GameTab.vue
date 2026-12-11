<template>
  <div class="space-y-3">
    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.identity') }}</h2>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.playerName') }}</span>
          <input v-model.trim="form.identity.playerName" class="input-control w-full" />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.clan') }}</span>
          <input v-model.trim="form.identity.clan" class="input-control w-full" />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.identitySource') }}</span>
          <select v-model="form.identity.source" class="input-control w-full">
            <option value="manual">{{ t('settings.manual') }}</option>
            <option value="config">{{ t('settings.config') }}</option>
          </select>
        </label>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" class="toolbar-button toolbar-button-primary" :disabled="savingIdentity" @click="saveIdentity">
          <Save :size="13" />
          {{ savingIdentity ? t('status.syncing') : t('settings.saveIdentity') }}
        </button>
        <button type="button" class="toolbar-button" @click="selectConfigPath">
          <FolderOpen :size="13" />
          {{ t('settings.selectConfig') }}
        </button>
        <span class="truncate text-[10px] text-[var(--text-muted)]">
          {{ app.configSummary?.path || app.bootstrapData?.configPath || '—' }}
        </span>
        <span v-if="app.configSummary?.found" class="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
          {{ t('settings.configFriends', { n: app.configSummary.friends.length }) }}
        </span>
      </div>
    </section>

    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.joinPreferred') }}</h2>
      <label class="block max-w-xs">
        <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.joinPreferred') }}</span>
        <select v-model="form.joinPreferred" class="input-control w-full">
          <option value="auto">{{ t('servers.auto') }}</option>
          <option value="ddnet">{{ t('servers.ddnet') }}</option>
          <option value="steam">{{ t('servers.steam') }}</option>
        </select>
      </label>
      <p class="mt-2 max-w-xl text-[11px] leading-5 text-[var(--text-muted)]">{{ t('settings.joinPreferredHint') }}</p>
    </section>

    <section class="panel p-4">
      <h2 class="mb-3 text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.presenceRefresh') }}</h2>
      <div class="max-w-xs">
        <NumberField v-model="form.presenceRefreshSeconds" :label="t('settings.presenceRefresh')" :min="5" :max="300" />
      </div>
      <p class="mt-2 max-w-xl text-[11px] leading-5 text-[var(--text-muted)]">{{ t('settings.presenceRefreshHint') }}</p>
    </section>

    <section class="panel p-4">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-[13px] font-semibold text-[var(--text-secondary)]">{{ t('settings.renameBlacklist') }}</h2>
        <button type="button" class="toolbar-button" @click="openAdd">
          <Plus :size="13" />
          {{ t('settings.renameBlacklistAdd') }}
        </button>
      </div>
      <p class="mb-3 max-w-xl text-[11px] leading-5 text-[var(--text-muted)]">{{ t('settings.renameBlacklistHint') }}</p>
      <div v-if="form.renameBlacklist.length === 0" class="py-4 text-center text-[11px] text-[var(--text-muted)]">
        {{ t('settings.renameBlacklistEmpty') }}
      </div>
      <div v-else class="space-y-1">
        <div
          v-for="(entry, index) in form.renameBlacklist"
          :key="`${entry.name}:${entry.clan}:${index}`"
          class="flex items-center gap-2 rounded-md bg-[var(--bg-elevated)] px-3 py-2 text-[11px]"
        >
          <span class="min-w-0 flex-1 truncate">
            {{ entry.clan ? `[${entry.clan}] ` : '' }}{{ entry.name }}
          </span>
          <button
            type="button"
            class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
            :aria-label="t('app.delete')"
            @click="requestRemove(index)"
          >
            <Trash2 :size="12" />
          </button>
        </div>
      </div>
    </section>

    <AppConfirm
      v-model="confirmOpen"
      :title="t('settings.renameBlacklistDeleteTitle')"
      :message="t('settings.renameBlacklistConfirmDelete')"
      @confirm="confirmRemove"
    />

    <AppDialog v-model="dialogOpen" :title="t('settings.renameBlacklistFormTitle')">
      <form class="space-y-3" @submit.prevent="saveEntry">
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.renameBlacklistName') }}</span>
          <input v-model.trim="draft.name" class="input-control w-full" required />
        </label>
        <label class="block">
          <span class="mb-1 block text-[11px] text-[var(--text-muted)]">{{ t('settings.renameBlacklistClan') }}</span>
          <input v-model.trim="draft.clan" class="input-control w-full" />
        </label>
        <div class="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button type="button" class="toolbar-button" @click="dialogOpen = false">{{ t('app.cancel') }}</button>
          <button type="submit" class="toolbar-button toolbar-button-primary">{{ t('app.save') }}</button>
        </div>
      </form>
    </AppDialog>
  </div>
</template>

<script setup lang="ts">
import { FolderOpen, Plus, Save, Trash2 } from 'lucide-vue-next'
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppConfirm from '@/components/common/AppConfirm.vue'
import AppDialog from '@/components/common/AppDialog.vue'
import NumberField from '@/components/settings/NumberField.vue'
import { useSettingsForm } from '@/components/settings/types'
import { useAppStore } from '@/stores/app'

const { t } = useI18n()
const app = useAppStore()
const form = useSettingsForm()

const savingIdentity = ref(false)
const dialogOpen = ref(false)
const confirmOpen = ref(false)
const pendingRemoveIndex = ref(-1)
const draft = reactive({ name: '', clan: '' })

function openAdd(): void {
  draft.name = ''
  draft.clan = ''
  dialogOpen.value = true
}

async function persistBlacklist(): Promise<void> {
  await app.updateSettings({
    renameBlacklist: form.renameBlacklist.map((entry) => ({ ...entry }))
  })
}

async function saveEntry(): Promise<void> {
  const name = draft.name.trim()
  if (!name) {
    return
  }
  form.renameBlacklist.push({ name, clan: draft.clan.trim() })
  dialogOpen.value = false
  await persistBlacklist()
}

function requestRemove(index: number): void {
  pendingRemoveIndex.value = index
  confirmOpen.value = true
}

async function confirmRemove(): Promise<void> {
  const index = pendingRemoveIndex.value
  pendingRemoveIndex.value = -1
  if (index < 0 || index >= form.renameBlacklist.length) {
    return
  }
  form.renameBlacklist.splice(index, 1)
  await persistBlacklist()
}

async function saveIdentity(): Promise<void> {
  savingIdentity.value = true
  try {
    await app.updateSettings({
      identity: {
        playerName: form.identity.playerName,
        clan: form.identity.clan,
        source: form.identity.source
      }
    })
  } finally {
    savingIdentity.value = false
  }
}

async function selectConfigPath(): Promise<void> {
  await app.selectConfigPath()
}
</script>
