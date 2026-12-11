import dayjs from 'dayjs'
import { describe, expect, it } from 'vitest'
import {
  formatClientScore,
  formatNumber,
  formatRank,
  formatRelativeTime,
  formatSourceLabel
} from '@/utils/format'

describe('format 句子级文案', () => {
  it('formatRelativeTime 输出中文相对时间', () => {
    expect(formatRelativeTime(new Date().toISOString())).toBe('刚刚')
    expect(formatRelativeTime(dayjs().subtract(5, 'minute').toISOString())).toBe('5 分钟前')
    expect(formatRelativeTime(dayjs().subtract(3, 'hour').toISOString())).toBe('3 小时前')
    expect(formatRelativeTime(dayjs().subtract(2, 'day').toISOString())).toBe('2 天前')
  })

  it('缺失值返回占位符', () => {
    expect(formatRelativeTime(null)).toBe('—')
    expect(formatNumber(null)).toBe('—')
    expect(formatRank(null)).toBe('未上榜')
  })

  it('服务器玩家分数：负值为哨兵、time 按厘秒显示', () => {
    expect(formatClientScore(-9999, 'points')).toBe('—')
    expect(formatClientScore(-1, 'time')).toBe('—')
    expect(formatClientScore(15, 'points')).toBe('15')
    expect(formatClientScore(4892, 'time')).toBe('0:48.92')
    expect(formatClientScore(125340, 'time')).toBe('20:53.40')
  })
})

describe('formatSourceLabel', () => {
  it('把已知来源翻译成中文，未知来源原样返回', () => {
    expect(formatSourceLabel('auto')).toBe('自动')
    expect(formatSourceLabel('official')).toBe('官方')
    expect(formatSourceLabel('mirror')).toBe('镜像')
    expect(formatSourceLabel('cache')).toBe('离线缓存')
    expect(formatSourceLabel('local')).toBe('本地索引')
    expect(formatSourceLabel('offline')).toBe('离线')
    // 后端新增来源时不能显示成 i18n 键名或空白。
    expect(formatSourceLabel('something-new')).toBe('something-new')
  })
})

