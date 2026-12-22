// O Windows limita a linha de comando a ~32 mil caracteres: nenhuma chamada do FFmpeg pode passar disso.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { Project } from '../src/types'
import { defaultText } from '../src/store'
import { clip, emptyProject, media } from './helpers'
import { FFMPEG, execute, ffmpeg, options, pixel, render, rmsDb, tempDir } from './export-util'

const require = createRequire(import.meta.url)
const { buildMixdownArgs, prepareExport } = require('../electron/export.cjs')

const dir = tempDir('miszt-linha-')
// Nome de pasta longo e cheio de caracteres que o grafo de filtros precisa escapar.
const long = path.join(dir, `Gravação do Gabriel's [2026], parte; final ${'x'.repeat(100)}`)
const red = path.join(long, 'vermelho.mp4')
const blue = path.join(long, 'azul.mp4')
const W = 160
const H = 90
const length = (args: string[]) => args.reduce((sum, a) => sum + a.length + 3, FFMPEG.length)

beforeAll(async () => {
  fs.mkdirSync(long, { recursive: true })
  for (const [color, file, freq] of [['red', red, 440], ['blue', blue, 880]] as const) {
    await ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=${W}x${H}:r=10:d=2`, '-f', 'lavfi', '-i', `sine=f=${freq}:d=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file])
  }
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** `count` clipes de 0,1 s alternando entre os dois vídeos (o último é azul). */
function manyClips(count: number): Project {
  const p = emptyProject()
  const m = (id: string, file: string) => ({ ...media(id, 'video', 2), path: file, width: W, height: H })
  const clips = Array.from({ length: count }, (_, i) => clip({ id: `k${i}`, mediaId: i % 2 ? 'b' : 'r', trackId: p.tracks[0].id, start: i / 10, duration: 0.1 }))
  return { ...p, width: W, height: H, fps: 10, media: { r: m('r', red), b: m('b', blue) }, clips }
}

describe('linha de comando com muitos clipes', () => {
  it('vídeo e áudio: exporta em lotes, sem passar do limite e com o conteúdo certo', async () => {
    const out = path.join(dir, 'muitos.mp4')
    const calls = await render(manyClips(240), out)
    for (const args of calls) expect(length(args)).toBeLessThan(30000)
    expect(calls.length).toBeGreaterThan(1)
    // Clipes do primeiro e do último lote aparecem.
    expect((await pixel(out, 0, 80, 45, W))[0]).toBeGreaterThan(200)
    expect((await pixel(out, 0.08, 80, 45, W))[2]).toBeGreaterThan(200)
    expect((await pixel(out, 23.78, 80, 45, W))[0]).toBeGreaterThan(200)
    expect((await pixel(out, 23.88, 80, 45, W))[2]).toBeGreaterThan(200)
    expect(await rmsDb(out, 0.2, 1.2)).toBeGreaterThan(-35)
    expect(await rmsDb(out, 22.5, 23.5)).toBeGreaterThan(-35)
  }, 180000)

  it('centenas de legendas viram uma entrada só e aparecem no tempo certo', async () => {
    const png = async (color: string) => {
      const file = path.join(dir, `${color}.png`)
      await ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=${W}x${H},format=rgba`, '-frames:v', '1', '-pix_fmt', 'rgba', file])
      return fs.readFileSync(file).toString('base64')
    }
    const white = await png('white')
    const green = await png('lime')
    const p = manyClips(1)
    p.tracks = [{ ...p.tracks[0], id: 'tx', name: 'Texto' }, ...p.tracks]
    p.clips = [clip({ id: 'fundo', mediaId: 'r', trackId: p.tracks[1].id, start: 0, duration: 2 })]
    const textImages: Record<string, string> = {}
    // 400 legendas de 0,3 s, alternando branco e verde, com um intervalo de 0,2 s entre elas.
    for (let i = 0; i < 400; i++) {
      p.clips.push(clip({ id: `leg${i}`, mediaId: null, trackId: 'tx', start: i * 0.5, duration: 0.3, text: { ...defaultText(), content: 'a', animation: 'none' } }))
      textImages[`leg${i}`] = i % 2 ? green : white
    }
    const { args } = await prepareExport({ project: p, textImages, colorMatrices: {}, options }, path.join(dir, 'x.mp4'), { workDir: path.join(dir, 'w400'), runFfmpeg: async () => { throw new Error('não deveria precisar de passagens extras') } })
    expect(length(args)).toBeLessThan(30000)
    expect(args.filter((a: string) => a === '-i')).toHaveLength(3) // vídeo de fundo, legendas e o áudio do vídeo

    p.clips = p.clips.slice(0, 11) // fundo + 10 legendas, para exportar de verdade
    const out = path.join(dir, 'legendas.mp4')
    await render(p, out, { textImages })
    for (const [t, rgb] of [[0.1, [1, 1, 1]], [0.4, [1, 0, 0]], [0.6, [0, 1, 0]], [0.9, [1, 0, 0]], [4.6, [0, 1, 0]]] as const) {
      const got = (await pixel(out, t, 80, 45, W)).map((v) => (v > 180 ? 1 : 0))
      expect(got, `t=${t}`).toEqual(rgb)
    }
  }, 180000)

  it('legendas com fade e deslizar em grupo continuam animadas', async () => {
    const file = path.join(dir, 'barra.png')
    // Faixa branca no meio de um quadro transparente (para ver o deslizamento).
    await ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H},format=rgba,geq=r=255:g=255:b=255:a='255*between(Y,40,49)'`, '-frames:v', '1', '-pix_fmt', 'rgba', file])
    const bar = fs.readFileSync(file).toString('base64')
    const p = emptyProject()
    const proj: Project = {
      ...p,
      width: W,
      height: H,
      fps: 10,
      tracks: [{ ...p.tracks[0], id: 'tx' }],
      clips: (['fade', 'slide', 'none'] as const).map((animation, i) => clip({ id: `a${i}`, mediaId: null, trackId: 'tx', start: i * 2, duration: 2, text: { ...defaultText(), content: 'a', animation } })),
    }
    const out = path.join(dir, 'anim.mp4')
    await render(proj, out, { textImages: { a0: bar, a1: bar, a2: bar } })
    const luma = async (t: number, y: number) => (await pixel(out, t, 80, y, W))[0]
    expect(await luma(0, 44)).toBeLessThan(30) // começo do fade: invisível
    expect(await luma(0.2, 44)).toBeGreaterThan(80)
    expect(await luma(0.2, 44)).toBeLessThan(180)
    expect(await luma(1, 44)).toBeGreaterThan(220)
    expect(await luma(1.9, 44)).toBeLessThan(90) // fim do fade
    expect(await luma(3, 44)).toBeGreaterThan(220) // deslizar já parado
    expect(await luma(2.2, 41)).toBeLessThan(40) // deslizar começa abaixo (6% de 90 px ≈ 5 px)
    expect(await luma(2.2, 51)).toBeGreaterThan(60)
    expect(await luma(4, 44)).toBeGreaterThan(220) // sem animação: inteiro desde o primeiro quadro
  }, 60000)

  it('animações quadro a quadro em grupo trocam de imagem no tempo certo', async () => {
    const png = async (color: string) => {
      const file = path.join(dir, `seq-${color}.png`)
      await ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=${W}x${H},format=rgba`, '-frames:v', '1', '-pix_fmt', 'rgba', file])
      return fs.readFileSync(file).toString('base64')
    }
    const frames = [{ png: await png('white'), duration: 0.5 }, { png: await png('lime'), duration: 0.5 }]
    const p = emptyProject()
    const text = { ...defaultText(), content: 'a', animation: 'karaoke' as const }
    const proj: Project = { ...p, width: W, height: H, fps: 10, tracks: [{ ...p.tracks[0], id: 'tx' }], clips: [0, 2].map((start) => clip({ id: `s${start}`, mediaId: null, trackId: 'tx', start, duration: 1, text })) }
    const out = path.join(dir, 'seq.mp4')
    const calls = await render(proj, out, { textSequences: { s0: frames, s2: frames } })
    expect(calls[0].filter((a) => a === '-i')).toHaveLength(1)
    const color = async (t: number) => (await pixel(out, t, 80, 45, W)).map((v) => (v > 180 ? 1 : 0))
    const colors: number[][] = []
    for (const t of [0.2, 0.7, 1.5, 2.2, 2.7]) colors.push(await color(t))
    expect(colors).toEqual([[1, 1, 1], [0, 1, 0], [0, 0, 0], [1, 1, 1], [0, 1, 0]])
  }, 60000)

  it('mixagem para transcrição: linha curta mesmo com centenas de clipes', async () => {
    const work = path.join(dir, "mix's work")
    fs.mkdirSync(work)
    const args = buildMixdownArgs(manyClips(400), 16000, work)
    expect(length(args)).toBeLessThan(30000)
    const r = await execute(FFMPEG, args)
    expect(r.status, String(r.stderr)).toBe(0)
    const pcm = new Float32Array(new Uint8Array(r.stdout).buffer)
    expect(pcm.length / 16000).toBeCloseTo(40, 0)
    const rms = (from: number) => Math.sqrt(pcm.subarray(from * 16000, (from + 1) * 16000).reduce((s, v) => s + v * v, 0) / 16000)
    expect(rms(0)).toBeGreaterThan(0.05)
    expect(rms(39)).toBeGreaterThan(0.05)
  }, 120000)

  it('mixagem curta continua funcionando', async () => {
    const args = buildMixdownArgs(manyClips(3), 16000, path.join(dir, 'mix-curta'))
    const r = await execute(FFMPEG, args)
    expect(r.status, String(r.stderr)).toBe(0)
    expect(r.stdout.length / 4 / 16000).toBeCloseTo(0.3, 1)
  })
})
