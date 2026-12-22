import { describe, expect, it } from 'vitest'
import { reduce } from '../src/store'
import { stemsRequest } from '../src/components/StemsDialog'
import type { Clip, Project } from '../src/types'
import { clip, emptyProject, media } from './helpers'

function withClips(...specs: (Partial<Clip> & { id: string; start: number; duration: number })[]): Project {
  const p = emptyProject()
  const v = p.tracks[0].id
  return { ...p, media: { m: media('m', 'video', 60) }, clips: specs.map((s) => clip({ mediaId: 'm', trackId: v, ...s })) }
}
const byId = (p: Project, id: string) => p.clips.find((c) => c.id === id)!
const ramp = [{ t: 0, v: 0 }, { t: 4, v: 1 }]

describe('dividir com rampa de volume', () => {
  it('as duas metades ganham o valor interpolado na borda', () => {
    const p = reduce(withClips({ id: 'a', start: 0, duration: 4, volumeKeys: ramp }), { type: 'split', time: 1, ids: ['a'] })
    const second = p.clips.find((c) => c.id !== 'a')!
    expect(byId(p, 'a').volumeKeys).toEqual([{ t: 0, v: 0 }, { t: 1, v: 0.25 }])
    expect(second.volumeKeys).toEqual([{ t: 0, v: 0.25 }, { t: 3, v: 1 }])
  })
})

describe('mudar a velocidade preserva o trecho de mídia', () => {
  it('desacelerar empurra os clipes seguintes e voltar a 1× restaura tudo', () => {
    const start = withClips({ id: 'a', start: 0, duration: 4 }, { id: 'b', start: 5, duration: 2 })
    const slow = reduce(start, { type: 'setSpeed', id: 'a', speed: 0.5 })
    expect(byId(slow, 'a').duration).toBeCloseTo(8)
    expect(byId(slow, 'b').start).toBeCloseTo(9)
    const back = reduce(slow, { type: 'setSpeed', id: 'a', speed: 1 })
    expect(byId(back, 'a').duration).toBeCloseTo(4)
    expect(byId(back, 'b').start).toBeCloseTo(5)
  })
})

describe('faixas separadas de um clipe com velocidade', () => {
  const source = () => withClips({ id: 'a', start: 2, duration: 3, in: 1, speed: 2 })

  it('pede ao Demucs o trecho de mídia realmente usado', () => {
    const p = source()
    expect(stemsRequest(byId(p, 'a'), p.media.m)).toMatchObject({ inPoint: 1, duration: 6 })
  })
  it('as trilhas novas têm a mesma velocidade e duração do clipe', () => {
    const p = reduce(source(), { type: 'addStems', sourceClipId: 'a', muteOriginal: true, items: [{ label: 'Voz', media: media('v', 'audio', 6) }] })
    const stem = p.clips.find((c) => c.mediaId === 'v')!
    expect(stem).toMatchObject({ start: 2, in: 0, speed: 2 })
    expect(stem.duration).toBeCloseTo(3)
  })
})

describe('aparar pela esquerda', () => {
  const base = () =>
    withClips({
      id: 'a',
      start: 2,
      duration: 4,
      in: 3,
      speed: 2,
      volumeKeys: ramp,
      keyframes: { x: [{ t: 3, v: 100, ease: 'linear' }] },
      text: { content: 'oi', words: [{ t0: 2, t1: 3, w: 'oi' }] } as unknown as Clip['text'],
    })

  it('desloca keyframes, rampa de volume e palavras, e ajusta o ponto de entrada', () => {
    const c = byId(reduce(base(), { type: 'trimStart', id: 'a', delta: 1 }), 'a')
    expect(c).toMatchObject({ start: 3, duration: 3, in: 5 })
    expect(c.keyframes.x![0].t).toBeCloseTo(2)
    expect(c.volumeKeys).toEqual([{ t: 0, v: 0.25 }, { t: 3, v: 1 }])
    expect(c.text!.words![0]).toMatchObject({ t0: 1, t1: 2 })
  })
  it('durante o arrasto calcula a partir do clipe original: voltar não perde keys', () => {
    const p = base()
    const from = byId(p, 'a')
    const far = reduce(p, { type: 'trimStart', id: 'a', delta: 1, from })
    const back = byId(reduce(far, { type: 'trimStart', id: 'a', delta: 0, from }), 'a')
    expect(back).toEqual(from)
  })
  it('não passa do começo da mídia nem encolhe abaixo do mínimo', () => {
    expect(byId(reduce(base(), { type: 'trimStart', id: 'a', delta: -10 }), 'a')).toMatchObject({ start: 0.5, in: 0, duration: 5.5 })
    expect(byId(reduce(base(), { type: 'trimStart', id: 'a', delta: 10 }), 'a').duration).toBeCloseTo(0.1)
  })
  it('é recusado quando invadiria o clipe anterior', () => {
    const p = withClips({ id: 'z', start: 0, duration: 2 }, { id: 'a', start: 2, duration: 4, in: 3 })
    expect(reduce(p, { type: 'trimStart', id: 'a', delta: -1 })).toBe(p)
  })
})
