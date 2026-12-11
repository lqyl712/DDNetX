import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SKIN_NAME,
  buildSkinManifest,
  isVanillaSkin,
  skinAssetUrl,
  teeSkinUrl
} from '@/utils/tee-canvas'

describe('teeSkinUrl', () => {
  it('builds an encoded DDNet skin URL without renderer fetch', () => {
    expect(teeSkinUrl('glow chinese')).toBe(
      'https://ddnet.org/skins/skin/glow%20chinese.png'
    )
  })
})

describe('skinAssetUrl', () => {
  it('keeps normal skins at the root directory', () => {
    expect(skinAssetUrl('default', 'normal', 'png')).toBe(
      'https://ddnet.org/skins/skin/default.png'
    )
  })

  it('places non-normal skins under a type directory with the given extension', () => {
    expect(skinAssetUrl('cry', 'community', 'webp')).toBe(
      'https://ddnet.org/skins/skin/community/cry.webp'
    )
  })

  it('defaults the extension to png', () => {
    expect(skinAssetUrl('default', 'normal')).toBe(
      'https://ddnet.org/skins/skin/default.png'
    )
  })
})

describe('buildSkinManifest', () => {
  it('indexes skins by lower-cased name', () => {
    const manifest = buildSkinManifest([
      { name: 'Default', type: 'normal', ext: 'png' },
      { name: 'cry', type: 'community', ext: 'webp' }
    ])

    expect(manifest.get('default')).toBe('https://ddnet.org/skins/skin/Default.png')
    expect(manifest.get('cry')).toBe('https://ddnet.org/skins/skin/community/cry.webp')
  })

  it('skips entries without a name', () => {
    const manifest = buildSkinManifest([{ name: '', type: 'normal', ext: 'png' }])
    expect(manifest.size).toBe(0)
  })
})

describe('isVanillaSkin', () => {
  it('treats an empty or default skin name as vanilla', () => {
    expect(DEFAULT_SKIN_NAME).toBe('default')
    expect(isVanillaSkin({})).toBe(true)
    expect(isVanillaSkin({ name: '' })).toBe(true)
    expect(isVanillaSkin({ name: '   ' })).toBe(true)
    expect(isVanillaSkin({ name: 'Default' })).toBe(true)
    expect(isVanillaSkin({ name: 'default', colorBody: 100 })).toBe(true)
  })

  it('treats a custom skin name or an explicit url as non-vanilla', () => {
    expect(isVanillaSkin({ name: 'cry' })).toBe(false)
    expect(isVanillaSkin({ name: 'default', url: 'https://example.com/skin.png' })).toBe(false)
  })
})

