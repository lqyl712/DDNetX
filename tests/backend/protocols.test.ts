import { describe, expect, it } from 'vitest'
import { buildJoinUrl } from '../../src-electron/utils/protocols'

describe('服务器加入协议', () => {
  it('生成 DDNet 与 Steam 协议地址', () => {
    expect(buildJoinUrl('1.2.3.4:8303', 'ddnet')).toBe('ddnet://1.2.3.4:8303')
    expect(buildJoinUrl('1.2.3.4:8303', 'steam')).toBe(
      'steam://rungameid/412220//1.2.3.4:8303'
    )
    expect(buildJoinUrl('1.2.3.4:8303', 'auto')).toBe('ddnet://1.2.3.4:8303')
  })
})
