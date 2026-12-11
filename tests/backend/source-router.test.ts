import { describe, expect, it } from 'vitest'
import {
  ALLOWED_HOSTS,
  SourceRouter,
  assertAllowedUrl,
  buildEndpoint,
  normalizeSearchQuery
} from '../../src-electron/services/SourceRouter'

describe('来源路由与查询归一化', () => {
  it('只接受白名单 HTTPS 域名', () => {
    expect(assertAllowedUrl('https://ddnet.org/players/?json2=a').hostname).toBe('ddnet.org')
    expect(() => assertAllowedUrl('http://ddnet.org/players')).toThrow(/HTTPS/)
    expect(() => assertAllowedUrl('https://ddnet.org.evil.example/players')).toThrow(/白名单/)
    expect(() => assertAllowedUrl('https://user:pass@ddnet.org/players')).toThrow(/凭据/)

    for (const host of ALLOWED_HOSTS) {
      expect(() => assertAllowedUrl(`https://${host}/`)).not.toThrow()
    }
  })

  it('auto 的 player-search 先镜像模糊搜索，再官方精确回退', () => {
    const router = new SourceRouter('auto')
    expect(router.attempts('player-search', { query: 'Alice' })).toEqual([
      {
        source: 'mirror',
        url: 'https://teeworlds.cn/api/players?query=Alice'
      },
      {
        source: 'official',
        url: 'https://ddnet.org/players/?json2=Alice'
      }
    ])

    expect(router.attempts('player-detail', { name: 'Alice' }).map((entry) => entry.source)).toEqual([
      'official',
      'mirror'
    ])

    router.setMode('mirror')
    expect(router.attempts('servers')).toEqual([
      { source: 'mirror', url: 'https://teeworlds.cn/api/servers' }
    ])

    router.setMode('offline')
    expect(router.attempts('servers')).toEqual([])
  })

  it('构造地图、排行、皮肤与 players.msgpack 语义 URL', () => {
    expect(buildEndpoint('map-detail', 'official', { map: 'Linear' })).toBe(
      'https://ddnet.org/maps/?json=Linear'
    )
    expect(buildEndpoint('ranks', 'official', { region: 'CHN' })).toBe(
      'https://ddnet.org/ranks/chn/'
    )
    expect(buildEndpoint('skins', 'mirror')).toBe('https://teeworlds.cn/api/skins')
    expect(buildEndpoint('player-index', 'official')).toBe('https://ddnet.org/players.msgpack')
    expect(buildEndpoint('player-search', 'mirror', { query: 'Al ice' })).toBe(
      'https://teeworlds.cn/api/players?query=Al%20ice'
    )
  })

  it('归一化空白与大小写', () => {
    expect(normalizeSearchQuery('  NameLESS   Tee  ')).toBe('nameless tee')
  })
})
