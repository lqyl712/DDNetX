import dayjs from 'dayjs'
import type { ServerInfo } from '@shared/contracts'
import i18n from '@/i18n'

// 名词表（来源/地区/地图类型）已全部迁入 i18n，代码中不再保留硬编码中文。

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—'
  }
  return new Intl.NumberFormat('zh-CN').format(value)
}

export function formatRank(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return i18n.global.t('player.unranked')
  }
  return `#${formatNumber(value)}`
}

// Server client scores carry two encodings: plain points, or a race time in
// centiseconds (score 4892 -> 48.92s). Negative values are sentinels for
// "no score"/"not in game" and must not be shown as numbers.
export function formatClientScore(
  score: number | null | undefined,
  kind: ServerInfo['clientScoreKind'] = 'unknown'
): string {
  if (score === null || score === undefined || !Number.isFinite(score) || score < 0) {
    return '—'
  }
  if (kind === 'time') {
    return formatClientTime(score)
  }
  return String(score)
}

function formatClientTime(centiseconds: number): string {
  const totalSeconds = centiseconds / 100
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds - minutes * 60
  return `${minutes}:${seconds.toFixed(2).padStart(5, '0')}`
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds <= 0) {
    return '—'
  }
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = Math.floor(seconds % 60)
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

/**
 * 在线时长：< 1 分钟「刚刚」，< 60 分钟「N 分钟」，再长用 H:MM:SS。
 *
 * 起始时间来自 `WatchedPresence.lastChangedAt`（进入当前状态的时刻），
 * 没有观测值时必须显示 '—'，不能假装他刚上线。
 */
export function formatOnlineDuration(
  since: string | null | undefined,
  now: number = Date.now()
): string {
  if (!since) {
    return '—'
  }
  const started = dayjs(since)
  if (!started.isValid()) {
    return '—'
  }
  const seconds = Math.max(0, Math.floor((now - started.valueOf()) / 1000))
  if (seconds < 60) {
    return i18n.global.t('time.justNow')
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return i18n.global.t('time.minutesDuration', { n: minutes })
  }
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  const restSeconds = seconds % 60
  return `${hours}:${String(restMinutes).padStart(2, '0')}:${String(restSeconds).padStart(2, '0')}`
}

export function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—'
  }
  const date = typeof value === 'number' ? dayjs.unix(value) : dayjs(value)
  return date.isValid() ? date.format('YYYY-MM-DD HH:mm') : '—'
}

export function formatShortDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—'
  }
  const date = typeof value === 'number' ? dayjs.unix(value) : dayjs(value)
  if (!date.isValid()) {
    return '—'
  }
  return date.isSame(dayjs(), 'year') ? date.format('MM-DD HH:mm') : date.format('YYYY-MM-DD')
}

export function formatRelativeTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—'
  }
  const date = typeof value === 'number' ? dayjs.unix(value) : dayjs(value)
  if (!date.isValid()) {
    return '—'
  }
  const minutes = dayjs().diff(date, 'minute')
  if (minutes < 1) {
    return i18n.global.t('time.justNow')
  }
  if (minutes < 60) {
    return i18n.global.t('time.minutesAgo', { n: minutes })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return i18n.global.t('time.hoursAgo', { n: hours })
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return i18n.global.t('time.daysAgo', { n: days })
  }
  return date.format('YYYY-MM-DD')
}

export function formatSourceLabel(source: string): string {
  const key = `source.${source}`
  return i18n.global.te(key) ? i18n.global.t(key) : source
}

export function formatLocationLabel(location: string | null | undefined): string {
  if (!location) {
    return i18n.global.t('geo.unknown')
  }
  const code = location.split(':').pop()?.trim().toLowerCase()
  if (!code) {
    return location
  }
  const key = `geo.country.${code}`
  return i18n.global.te(key) ? i18n.global.t(key) : location.toUpperCase()
}

