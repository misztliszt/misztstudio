import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportOptions, Project } from '../src/types'
import { defaultText, reduce } from '../src/store'
import { clip, emptyProject, media } from './helpers'
import { execute, ffmpeg, frame } from './export-util'

const require = createRequire(import.meta.url)
const { prepareExport } = require('../electron/export.cjs')
const FFMPEG: string = require('ffmpeg-static')
const FFPROBE: string = require('ffprobe-static').path

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miszt-test-'))
const file = (name: string) => path.join(dir, name)

async function probe(f: string) {
  const r = await execute(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', f])
  return JSON.parse(r.stdout.toString('utf8')) as { format: { duration: string }; streams: { codec_type: string; codec_name: string; width?: number; height?: number }[] }
}
/** Volume médio (dB) de um trecho. */
async function meanDb(f: string, from: number, to: number, filter = 'anull') {
  const log = await ffmpeg(['-ss', String(from), '-to', String(to), '-i', f, '-af', `${filter},volumedetect`, '-f', 'null', '-'])
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(log)![1])
}
async function integratedLufs(f: string) {
  const log = await ffmpeg(['-i', f, '-af', 'ebur128', '-f', 'null', '-'])
  const all = [...log.matchAll(/I:\s+(-?[\d.]+) LUFS/g)]
  return Number(all[all.length - 1][1])
}

async function exportProject(project: Project, out: string, options: Partial<ExportOptions> = {}, extra: Record<string, unknown> = {}) {
  const { args } = await prepareExport(
    { project, textImages: {}, colorMatrices: {}, ...extra, options: { format: 'mp4', codec: 'h264', resolution: 0, fps: 0, quality: 'small', normalize: false, fileName: 'x', ...options } },
    out,
    { workDir: file(`work-${path.basename(out)}`), runFfmpeg: async (a: string[]) => await ffmpeg(a) },
  )
  await ffmpeg(args)
  return await probe(out)
}

/** Projeto 640×360 com um vídeo de 3 s (com tom de 440 Hz). */
function videoProject(): Project {
  const p = emptyProject()
  const m = { ...media('a', 'video', 3), path: file('a.mp4'), width: 640, height: 360 }
  return { ...p, width: 640, height: 360, fps: 30, media: { a: m }, clips: [clip({ id: 'c1', mediaId: 'a', trackId: p.tracks[0].id, start: 0, duration: 3 })] }
}

beforeAll(async () => {
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file('a.mp4')])
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=f=220:d=6', '-af', 'volume=0.5', '-ar', '48000', '-ac', '2', file('music.wav')])
  // "Voz": rajadas de ruído de 1 a 2 s e de 4 a 5 s.
  await ffmpeg(['-f', 'lavfi', '-i', 'anoisesrc=d=6:a=0.3', '-af', "volume='between(t,1,2)+between(t,4,5)':eval=frame", '-ar', '48000', '-ac', '2', file('voice.wav')])
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('exportação', () => {
  it('MP4 com vídeo H.264 e áudio AAC na duração da timeline', async () => {
    const info = await exportProject(videoProject(), file('out.mp4'))
    expect(Number(info.format.duration)).toBeCloseTo(3, 0)
    expect(info.streams.find((s) => s.codec_type === 'video')).toMatchObject({ codec_name: 'h264', width: 640, height: 360 })
    expect(info.streams.some((s) => s.codec_type === 'audio')).toBe(true)
  })

  it('velocidade 2× deixa o vídeo com metade da duração', async () => {
    const p = reduce(videoProject(), { type: 'setSpeed', id: 'c1', speed: 2 })
    const info = await exportProject(p, file('fast.mp4'))
    expect(Number(info.format.duration)).toBeCloseTo(1.5, 0)
  })

  /** Exporta o projeto de vídeo com o primeiro clipe alterado. */
  async function variant(name: string, change: (c: Project['clips'][number]) => Partial<Project['clips'][number]>) {
    const p = videoProject()
    p.clips[0] = { ...p.clips[0], ...change(p.clips[0]) }
    const info = await exportProject(p, file(`${name}.mp4`))
    expect(Number(info.format.duration)).toBeCloseTo(3, 0)
    return file(`${name}.mp4`)
  }
  let plain = ''
  const baseline = async () => (plain ||= await variant('sem-efeito', () => ({})))
  const luma = (f: Buffer, x: number, y: number) => (f[(y * 640 + x) * 3] + f[(y * 640 + x) * 3 + 1] + f[(y * 640 + x) * 3 + 2]) / 3
  /** Diferença média entre dois quadros (0–255); `map` troca a posição lida no segundo. */
  const diff = (a: Buffer, b: Buffer, map: (x: number, y: number) => [number, number] = (x, y) => [x, y]) => {
    let sum = 0
    for (let y = 0; y < 360; y += 2)
      for (let x = 0; x < 640; x += 2) {
        const [mx, my] = map(x, y)
        sum += Math.abs(luma(a, x, y) - luma(b, mx, my))
      }
    return sum / (180 * 320)
  }
  const mean = (f: Buffer) => f.reduce((s, v) => s + v, 0) / f.length
  /** Média das diferenças entre pixels vizinhos: cai com desfoque, sobe com granulado. */
  const detail = (f: Buffer) => {
    let sum = 0
    for (let y = 0; y < 360; y++) for (let x = 0; x < 639; x++) sum += Math.abs(luma(f, x, y) - luma(f, x + 1, y))
    return sum / (360 * 639)
  }
  const effect = (name: string, effects: Partial<Project['clips'][number]['effects']>) => variant(name, (c) => ({ effects: { ...c.effects, ...effects } }))

  it('desfoque reduz os detalhes', async () => {
    const out = await effect('blur', { blur: 8 })
    expect(detail(await frame(out, 1))).toBeLessThan(detail(await frame(await baseline(), 1)) * 0.85)
  })

  it('vinheta escurece os cantos e preserva o centro', async () => {
    const a = await frame(await baseline(), 1)
    const b = await frame(await effect('vignette', { vignette: 1 }), 1)
    const corner = (f: Buffer) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((s, k) => s + luma(f, 4 + k * 3, 4 + k), 0) / 8
    expect(corner(b)).toBeLessThan(corner(a) * 0.5)
    expect(Math.abs(luma(b, 320, 180) - luma(a, 320, 180))).toBeLessThan(15)
  })

  it('granulado adiciona ruído', async () => {
    const out = await effect('grain', { grain: 1 })
    expect(diff(await frame(await baseline(), 1), await frame(out, 1))).toBeGreaterThan(1.5)
  })

  it('tremor desloca o quadro', async () => {
    const out = await effect('shake', { shake: 1 })
    expect(diff(await frame(await baseline(), 1), await frame(out, 1))).toBeGreaterThan(5)
  })

  it('espelho inverte a imagem na horizontal', async () => {
    const a = await frame(await baseline(), 1)
    const b = await frame(await effect('mirror', { mirror: true }), 1)
    const flipped = (x: number, y: number): [number, number] => [639 - x, y]
    expect(diff(b, a, flipped)).toBeLessThan(5)
    expect(diff(b, a)).toBeGreaterThan(20)
  })

  it('brilho e contraste mudam a imagem', async () => {
    const out = await variant('cor', (c) => ({ color: { ...c.color, brightness: -0.4, contrast: 1 } }))
    expect(mean(await frame(out, 1))).toBeLessThan(mean(await frame(await baseline(), 1)) - 30)
  })

  it('transições de zoom e giro atuam só na entrada e na saída', async () => {
    const out = await variant('trans', () => ({ transitionIn: { type: 'zoomIn', duration: 0.5 }, transitionOut: { type: 'spin', duration: 0.5 } }))
    const base = await baseline()
    expect(diff(await frame(base, 0.1), await frame(out, 0.1))).toBeGreaterThan(20)
    expect(diff(await frame(base, 1.5), await frame(out, 1.5))).toBeLessThan(3)
    expect(diff(await frame(base, 2.8), await frame(out, 2.8))).toBeGreaterThan(20)
  })

  it('keyframes de escala e rotação mudam o quadro ao longo do tempo', async () => {
    const out = await variant('keys', () => ({ keyframes: { scale: [{ t: 0, v: 0.5, ease: 'ease' }, { t: 2, v: 1, ease: 'linear' }], rotation: [{ t: 2, v: 0, ease: 'linear' }, { t: 3, v: 45, ease: 'linear' }] } }))
    // Escala 0,5 no começo: o canto fica preto; em 2 s o quadro volta ao normal; girando, o canto escurece.
    expect(luma(await frame(out, 0), 20, 20)).toBeLessThan(25)
    expect(diff(await frame(await baseline(), 2), await frame(out, 2))).toBeLessThan(3)
    expect(luma(await frame(out, 2.9), 5, 5)).toBeLessThan(25)
  })

  it('giro + cor + espelho não derrubam o FFmpeg (regressão) e aparecem no quadro', async () => {
    const out = await variant('spin-color', (c) => ({ transitionOut: { type: 'spin', duration: 0.5 }, color: { ...c.color, brightness: 0.1, contrast: 1.2 }, effects: { ...c.effects, mirror: true } }))
    const a = await frame(await baseline(), 1)
    const b = await frame(out, 1)
    expect(diff(b, a, (x, y) => [639 - x, y])).toBeGreaterThan(3) // cor aplicada
    expect(diff(b, a, (x, y) => [639 - x, y])).toBeLessThan(diff(b, a)) // espelhado
    expect(luma(await frame(out, 2.9), 5, 5)).toBeLessThan(25) // girando
  })

  it.each([
    ['mp3', 'mp3'],
    ['wav', 'pcm_s24le'],
    ['webm', 'vp9'],
  ] as const)('formato %s', async (format, codec) => {
    const info = await exportProject(videoProject(), file(`out.${format}`), { format })
    expect(info.streams.map((s) => s.codec_name)).toContain(codec)
  })

  it('normaliza o volume para −14 LUFS', async () => {
    await exportProject(videoProject(), file('loud.wav'), { format: 'wav', normalize: true })
    expect(Math.abs(await integratedLufs(file('loud.wav')) + 14)).toBeLessThan(1.5)
  })

  // A voz audível entra na mixagem; a música (220 Hz) é medida separada dela (ruído) por um filtro.
  // Os casos de voz muda, volume 0 e efeitos estão em export-audio.test.ts.
  it('ducking abaixa a música enquanto há voz', async () => {
    const p = emptyProject()
    const music = { ...p.tracks[1], id: 'music', name: 'Música' }
    const voice = { ...p.tracks[1], id: 'voice', name: 'Voz' }
    music.fx = { ...music.fx, duck: { enabled: true, source: 'voice', depth: 12 } }
    const proj: Project = {
      ...p,
      tracks: [p.tracks[0], music, voice],
      media: { m: { ...media('m', 'audio', 6), path: file('music.wav') }, v: { ...media('v', 'audio', 6), path: file('voice.wav') } },
      clips: [clip({ id: 'cm', mediaId: 'm', trackId: 'music', start: 0, duration: 6 }), clip({ id: 'cv', mediaId: 'v', trackId: 'voice', start: 0, duration: 6 })],
    }
    await exportProject(proj, file('duck.wav'), { format: 'wav' })
    const onlyMusic = 'bandpass=f=220:width_type=h:w=20,bandpass=f=220:width_type=h:w=20'
    const quiet = await meanDb(file('duck.wav'), 1.3, 1.8, onlyMusic)
    const normal = await meanDb(file('duck.wav'), 2.8, 3.4, onlyMusic)
    expect(normal - quiet).toBeGreaterThan(8)
  })

  it('texto vira uma camada por cima do vídeo', async () => {
    const p = videoProject()
    p.tracks = [{ ...p.tracks[0], id: 'tx', name: 'Texto' }, ...p.tracks]
    p.clips.push(clip({ id: 't1', mediaId: null, trackId: 'tx', start: 0.5, duration: 1, text: { ...defaultText(), content: 'Olá' } }))
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=640x360', '-frames:v', '1', file('txt.png')])
    const info = await exportProject(p, file('text.mp4'), {}, { textImages: { t1: fs.readFileSync(file('txt.png')).toString('base64') } })
    expect(Number(info.format.duration)).toBeCloseTo(3, 0)
    // No meio do texto o quadro fica branco (a imagem cobre tudo).
    const raw = await execute(FFMPEG, ['-ss', '1', '-i', file('text.mp4'), '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    expect(raw.stdout[0]).toBeGreaterThan(230)
  })
})
