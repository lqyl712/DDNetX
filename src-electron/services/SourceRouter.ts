import type { DataSourceMode } from '@shared/contracts'
import { AppException } from '../utils/result'

export const ALLOWED_HOSTS = [
  'master1.ddnet.org',
  'info.ddnet.org',
  'ddnet.org',
  'teeworlds.cn'
] as const

export type AllowedHost = (typeof ALLOWED_HOSTS)[number]
export type RemoteSource = 'official' | 'mirror'

export interface EndpointKindParams {
  query?: string
  name?: string
  map?: string
  region?: string
}

export interface SourceAttempt {
  source: RemoteSource
  url: string
}

export function assertAllowedUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new AppException('INVALID_URL', '请求地址无效')
  }

  if (url.protocol !== 'https:') {
    throw new AppException('URL_NOT_ALLOWED', '仅允许 HTTPS 请求')
  }

  if (url.username || url.password || url.hash) {
    throw new AppException('URL_NOT_ALLOWED', '请求地址不能包含凭据或片段')
  }

  if (!ALLOWED_HOSTS.includes(url.hostname as AllowedHost)) {
    throw new AppException('URL_NOT_ALLOWED', `域名不在白名单中：${url.hostname}`)
  }

  return url
}

export function sourceForUrl(rawUrl: string): RemoteSource {
  const host = assertAllowedUrl(rawUrl).hostname
  return host === 'teeworlds.cn' ? 'mirror' : 'official'
}

export function buildEndpoint(
  kind:
    | 'servers'
    | 'game-info'
    | 'player-search'
    | 'player-detail'
    | 'maps'
    | 'map-detail'
    | 'ranks'
    | 'latest'
    | 'skins'
    | 'player-index',
  source: RemoteSource,
  params: EndpointKindParams = {}
): string {
  const query = params.query?.trim() ?? ''
  const name = params.name?.trim() ?? ''
  const map = params.map?.trim() ?? ''
  const region = params.region?.trim().toLowerCase() ?? ''

  if (source === 'official') {
    switch (kind) {
      case 'servers':
        return 'https://master1.ddnet.org/ddnet/15/servers.json'
      case 'game-info':
        return 'https://info.ddnet.org/info'
      case 'player-search':
        return `https://ddnet.org/players/?json2=${encodeURIComponent(query)}`
      case 'player-detail':
        return `https://ddnet.org/players/?json2=${encodeURIComponent(name)}`
      case 'maps':
        return 'https://ddnet.org/releases/maps.json'
      case 'map-detail':
        return `https://ddnet.org/maps/?json=${encodeURIComponent(map)}`
      case 'ranks':
        return `https://ddnet.org/ranks/${region ? `${encodeURIComponent(region)}/` : ''}`
      case 'latest':
        return 'https://ddnet.org/maps/?latest=1'
      case 'skins':
        return 'https://ddnet.org/skins/skin/skins.json'
      case 'player-index':
        return 'https://ddnet.org/players.msgpack'
    }
  }

  switch (kind) {
    case 'servers':
      return 'https://teeworlds.cn/api/servers'
    case 'game-info':
      return 'https://teeworlds.cn/apps/servers'
    case 'player-search':
      return `https://teeworlds.cn/api/players?query=${encodeURIComponent(query)}`
    case 'player-detail':
      return `https://teeworlds.cn/api/player-detail/${encodeURIComponent(name)}`
    case 'maps':
      return 'https://teeworlds.cn/api/maps'
    case 'map-detail':
      return `https://teeworlds.cn/ddnet/maps/${encodeURIComponent(map)}`
    case 'ranks':
      return `https://teeworlds.cn/ddnet/ranks/${region ? `${encodeURIComponent(region)}/` : ''}`
    case 'latest':
      return 'https://teeworlds.cn/api/latest'
    case 'skins':
      return 'https://teeworlds.cn/api/skins'
    case 'player-index':
      return 'https://teeworlds.cn/players.msgpack'
  }
}

export class SourceRouter {
  constructor(private mode: DataSourceMode = 'auto') {}

  setMode(mode: DataSourceMode): void {
    this.mode = mode
  }

  getMode(): DataSourceMode {
    return this.mode
  }

  attempts(
    kind:
      | 'servers'
      | 'game-info'
      | 'player-search'
      | 'player-detail'
      | 'maps'
      | 'map-detail'
      | 'ranks'
      | 'latest'
      | 'skins'
      | 'player-index',
    params: EndpointKindParams = {}
  ): SourceAttempt[] {
    if (this.mode === 'offline') {
      return []
    }

    const sources: RemoteSource[] =
      this.mode === 'auto'
        ? kind === 'player-search'
          ? ['mirror', 'official']
          : ['official', 'mirror']
        : [this.mode]

    return sources.map((source) => ({
      source,
      url: buildEndpoint(kind, source, params)
    }))
  }
}

export function normalizeSearchQuery(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

export function isNotModified(status: number): boolean {
  return status === 304
}
