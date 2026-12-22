// O deck passa o <audio> pelo Web Audio. A mídia vem de media:// (outra origem que a interface):
// sem `crossOrigin`, o Chromium entrega só zeros e o Modo DJ fica mudo.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Deck } from '../src/dj'

/** Nó de áudio falso: aceita qualquer ligação e parâmetro. */
function node(): any {
  const param = () => ({ value: 0, setTargetAtTime() {} })
  return { gain: param(), frequency: param(), Q: param(), fftSize: 0, connect: (to: unknown) => to, disconnect() {} }
}

afterEach(() => vi.unstubAllGlobals())

describe('áudio do deck', () => {
  it('pede a mídia com CORS antes de definir o endereço', async () => {
    const order: string[] = []
    class FakeAudio {
      readyState = 1
      duration = 10
      paused = true
      set crossOrigin(v: string) {
        order.push(`crossOrigin=${v}`)
      }
      set src(_v: string) {
        order.push('src')
      }
      addEventListener() {}
    }
    vi.stubGlobal('Audio', FakeAudio)
    vi.stubGlobal('BiquadFilterNode', function () {
      return node()
    })
    const ctx = { currentTime: 0, createGain: node, createAnalyser: node, createMediaElementSource: node } as unknown as AudioContext
    const deck = new Deck('A', ctx, node())
    await deck.load({ media: {} as never, bpm: null, offset: 0, key: null }, [{ url: 'media://local/a.wav', name: 'a' }])
    expect(order).toEqual(['crossOrigin=anonymous', 'src'])
  })
})
