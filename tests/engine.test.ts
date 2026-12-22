import { describe, expect, it, vi } from 'vitest'
import { PlaybackEngine } from '../src/engine'
import { emptyProject, media } from './helpers'

vi.mock('../src/audio', () => ({ AudioGraph: class { init() {} }, clipGainAt: () => 1 }))

class FakeImage {
  src = ''
  crossOrigin = ''
  onload: (() => void) | null = null
}
vi.stubGlobal('Image', FakeImage)

describe('cache de imagens da prévia', () => {
  it('imagem relocalizada é recarregada com a URL nova', () => {
    const engine = new PlaybackEngine() as unknown as { project: unknown; image: (id: string) => FakeImage }
    const img = media('i', 'image', 0)
    engine.project = { ...emptyProject(), media: { i: img } }
    const first = engine.image('i')
    expect(engine.image('i')).toBe(first)
    engine.project = { ...emptyProject(), media: { i: { ...img, url: 'media://local/novo' } } }
    expect(engine.image('i').src).toBe('media://local/novo')
  })
})
