<template>
  <div data-testid="page-server-detail" class="h-full overflow-y-auto p-4">
    <div class="mx-auto max-w-4xl space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="toolbar-button" @click="goBack">
          <ArrowLeft :size="13" />
          {{ t('serverDetail.backToList') }}
        </button>
        <span class="ml-auto text-[10px] text-[var(--text-muted)]">{{ displayAddress }}</span>
      </div>

      <PageState
        :loading="loading"
        :error="error"
        :empty="!server"
        :has-data="Boolean(server)"
        :retry="() => loadServer()"
      >
        <template #empty>
          <ServerOff :size="22" />
          <div class="max-w-sm text-center">
            <div class="text-[12px] text-[var(--text-secondary)]">{{ t('serverDetail.notFound') }}</div>
            <div class="mt-1 text-[11px] leading-4 text-[var(--text-muted)]">
              {{ t('serverDetail.notFoundHint') }}
            </div>
          </div>
          <button type="button" class="toolbar-button" @click="goBack">
            <ArrowLeft :size="13" />
            {{ t('serverDetail.backToList') }}
          </button>
        </template>

        <section v-if="server" class="panel min-h-0 overflow-hidden">
          <ServerDetailPanel :server="server" />
        </section>
      </PageState>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ServerInfo } from '@shared/contracts'
import { ArrowLeft, ServerOff } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getDdnetxApi, getErrorMessage, unwrapResult } from '@/api/client'
import PageState from '@/components/common/PageState.vue'
import ServerDetailPanel from '@/components/server/ServerDetailPanel.vue'
import { useDataStore } from '@/stores/data'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const data = useDataStore()

/**
 * vue-router 已经对 route.params 做过一次 decodeURIComponent。
 * 地址里含 `%`（极少见）时再解一次会抛 URIError，这里做一次容错解码。
 */
function routeParamAddress(value: unknown): string {
  const raw = String(value ?? '')
  if (!raw.includes('%')) {
    return raw
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

const address = computed(() => routeParamAddress(route.params.address))
const displayAddress = computed(() => address.value || '—')

const server = ref<ServerInfo | null>(null)
const loading = ref(false)
const error = ref('')

/**
 * 按地址取服务器详情。
 *
 * 优先走 `data.getServer(address)`（主进程按地址查自己的缓存，不发网络请求，
 * 覆盖首页只拉了前 100 台的情况）；IPC 不可用时退回在已加载的 `data.servers`
 * 里按地址查找。
 */
async function fetchServer(target: string): Promise<ServerInfo | null> {
  const api = getDdnetxApi()
  if (api) {
    return unwrapResult(api.data.getServer(target))
  }
  return data.servers.find((item) => item.address === target) ?? null
}

async function loadServer(): Promise<void> {
  const target = address.value
  if (!target) {
    server.value = null
    return
  }

  loading.value = true
  error.value = ''
  try {
    server.value = await fetchServer(target)
  } catch (cause) {
    server.value = null
    error.value = getErrorMessage(cause)
  } finally {
    loading.value = false
  }
}

function goBack(): void {
  void router.push('/servers')
}

watch(
  address,
  () => {
    void loadServer()
  },
  { immediate: true }
)
</script>
