// Vídeo da exportação: transparência com efeitos, GIF e resolução.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { Project, VideoEffects } from '../src/types'
import { clip, emptyProject, media } from './helpers'
import { ffmpeg, options, pixel, render, tempDir } from './export-util'

const require = createRequire(import.meta.url)
const { prepareExport } = require('../electron/export.cjs')

const dir = tempDir('miszt-video-')
const file = (name: string) => path.join(dir, name)
const W = 160
const H = 90

beforeAll(async () => {
  await ffmpeg(['-f', 'lavfi', '-i', `color=red:s=${W}x${H}`, '-frames:v', '1', file('red.png')])
  // Quadro transparente com um quadrado branco no meio.
  await ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H},format=rgba,geq=r=255:g=255:b=255:a='255*between(X,60,99)*between(Y,25,64)'`, '-frames:v', '1', '-pix_fmt', 'rgba', file('cut.png')])
  // GIF animado: 0,4 s vermelho e 0,4 s azul.
  await ffmpeg(['-f', 'lavfi', '-i', `color=red:s=${W}x${H}:r=5:d=0.4`, '-f', 'lavfi', '-i', `color=blue:s=${W}x${H}:r=5:d=0.4`, '-filter_complex', '[0][1]concat=n=2', file('anim.gif')])
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

function layers(top: string, effects: Partial<VideoEffects> = {}): Project {
  const p = emptyProject()
  const back = { ...p.tracks[0], id: 'back' }
  const front = { ...p.tracks[0], id: 'front' }
  const image = (id: string, name: string) => ({ ...media(id, 'image', 5), path: file(name), width: W, height: H })
  const c = clip({ id: 'f', mediaId: 'f', trackId: 'front', start: 0, duration: 2 })
  return {
    ...p,
    width: W,
    height: H,
    fps: 10,
    tracks: [front, back],
    media: { f: image('f', top), b: image('b', 'red.png') },
    clips: [{ ...c, effects: { ...c.effects, ...effects } }, clip({ id: 'b', mediaId: 'b', trackId: 'back', start: 0, duration: 2 })],
  }
}

describe('efeitos preservam a transparência', () => {
  it.each([
    ['vinheta', { vignette: 1 }],
    ['granulado', { grain: 1 }],
    ['desfoque', { blur: 2 }],
    ['vinheta + granulado + desfoque', { vignette: 1, grain: 1, blur: 2 }],
  ])('%s: a área transparente continua mostrando a camada de baixo', async (name, effects) => {
    const out = file(`${name.replace(/\W/g, '')}.mp4`)
    await render(layers('cut.png', effects), out)
    for (const [x, y] of [[4, 4], [20, 45], [150, 80]]) {
      const [r, g, b] = await pixel(out, 1, x, y, W)
      expect(r, `vermelho em ${x},${y}`).toBeGreaterThan(235)
      expect(g).toBeLessThan(25)
      expect(b).toBeLessThan(25)
    }
    expect((await pixel(out, 1, 80, 45, W))[1]).toBeGreaterThan(150) // o quadrado continua lá
  })
})

describe('vinheta com a mesma curva da prévia (src/engine.ts, vignetted)', () => {
  // Gradiente radial de min(w,h)*0,25 até hypot(w,h)/2: preto com opacidade de 0 a 0,85 × intensidade.
  const gain = (x: number, y: number, amount: number) => {
    const inner = Math.min(W, H) * 0.25
    const t = (Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2) - inner) / (Math.hypot(W, H) / 2 - inner)
    return 1 - 0.85 * amount * Math.min(1, Math.max(0, t))
  }

  it.each([1, 0.5])('intensidade %s: cada pixel é escurecido como na prévia', async (amount) => {
    await ffmpeg(['-f', 'lavfi', '-i', `color=0xC89664:s=${W}x${H},format=rgb24`, '-frames:v', '1', file('solid.png')])
    await render(layers('solid.png'), file('v-sem.mp4'))
    await render(layers('solid.png', { vignette: amount }), file(`v-${amount}.mp4`))
    for (const [x, y] of [[80, 45], [110, 45], [130, 45], [30, 20], [150, 80], [4, 4], [80, 4]]) {
      const plain = await pixel(file('v-sem.mp4'), 1, x, y, W)
      const got = await pixel(file(`v-${amount}.mp4`), 1, x, y, W)
      got.forEach((v, k) => expect(Math.abs(v - plain[k] * gain(x, y, amount)), `pixel ${x},${y} canal ${k}: ${v}`).toBeLessThan(7))
    }
  })

  it('no PNG transparente, a curva vale dentro da imagem e o fundo fica intacto', async () => {
    // Retângulo branco grande, para a borda dele pegar uma parte forte da curva.
    await ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H},format=rgba,geq=r=255:g=255:b=255:a='255*between(X,20,139)*between(Y,10,79)'`, '-frames:v', '1', '-pix_fmt', 'rgba', file('big.png')])
    const out = file('v-cut.mp4')
    await render(layers('big.png', { vignette: 1 }), out)
    for (const [x, y] of [[30, 20], [80, 45], [129, 69], [110, 45]]) {
      for (const v of await pixel(out, 1, x, y, W)) expect(Math.abs(v - 255 * gain(x, y, 1)), `pixel ${x},${y}: ${v}`).toBeLessThan(10)
    }
    expect((await pixel(out, 1, 4, 4, W))[0]).toBeGreaterThan(235)
  })
})

describe('GIF na timeline', () => {
  it('exporta mostrando o primeiro quadro, como a prévia, durante todo o clipe', async () => {
    const out = file('gif.mp4')
    const p = layers('anim.gif')
    p.media.f = { ...p.media.f, path: file('anim.gif') }
    await render(p, out)
    for (const t of [0, 0.6, 1.9]) {
      const [r, , b] = await pixel(out, t, 80, 45, W)
      expect(r, `t=${t}`).toBeGreaterThan(200)
      expect(b, `t=${t}`).toBeLessThan(60)
    }
  })
})

describe('resolução de saída', () => {
  async function graphFor(resolution: unknown) {
    const { args } = await prepareExport({ project: layers('cut.png'), textImages: {}, colorMatrices: {}, options: { ...options, resolution } }, file('r.mp4'), { workDir: file('work-r'), runFfmpeg: async () => {} })
    return args[args.indexOf('-filter_complex') + 1] as string
  }

  it.each(['720', '2,movie=C\\x', 45.5, -90, Infinity, NaN, 1e9, {}])('valor inválido %s não entra no grafo', async (bad) => {
    const graph = await graphFor(bad)
    expect(graph).toContain('format=yuv420p[vout]')
    expect(graph).not.toContain('movie')
  })

  it('inteiro válido redimensiona (ímpar vira par)', async () => {
    expect(await graphFor(180)).toContain('scale=-2:180:flags=lanczos')
    expect(await graphFor(181)).toContain('scale=-2:182:flags=lanczos')
  })
})
