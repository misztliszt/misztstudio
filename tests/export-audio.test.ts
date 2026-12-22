// Áudio da exportação igual ao da prévia (src/audio.ts): ducking e compressor.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Project, Track } from '../src/types'
import { clip, emptyProject, media } from './helpers'
import { ffmpeg, render, rmsDb, tempDir } from './export-util'

const dir = tempDir('miszt-audio-')
const file = (name: string) => path.join(dir, name)
const wav = (name: string, expr: string, duration = 6) => ffmpeg(['-f', 'lavfi', '-i', `aevalsrc='${expr}|${expr}':s=48000:d=${duration}`, '-c:a', 'pcm_f32le', file(name)])

beforeAll(async () => {
  await wav('music.wav', '0.25*sin(2*PI*220*t)')
  // "Voz": 3 kHz de 1 a 2,5 s (a música é medida só abaixo de 500 Hz).
  await wav('voice.wav', '0.3*sin(2*PI*3000*t)*between(t,1,2.5)')
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

function duckProject(voiceChange: (voice: Track) => Partial<Track> = () => ({})): Project {
  const p = emptyProject()
  const music = { ...p.tracks[1], id: 'music', name: 'Música' }
  music.fx = { ...music.fx, duck: { enabled: true, source: 'voice', depth: 12 } }
  const base = { ...p.tracks[1], id: 'voice', name: 'Voz' }
  const voice = { ...base, ...voiceChange(base) }
  return {
    ...p,
    tracks: [p.tracks[0], music, voice],
    media: { m: { ...media('m', 'audio', 6), path: file('music.wav') }, v: { ...media('v', 'audio', 6), path: file('voice.wav') } },
    clips: [clip({ id: 'cm', mediaId: 'm', trackId: 'music', start: 0, duration: 6 }), clip({ id: 'cv', mediaId: 'v', trackId: 'voice', start: 0, duration: 6 })],
  }
}

/** Quanto a música abaixa (dB) enquanto a voz fala. */
async function ducked(name: string, p: Project) {
  await render(p, file(name), {}, { format: 'wav' })
  const music = 'lowpass=f=500,lowpass=f=500'
  return await rmsDb(file(name), 3.8, 4.8, music) - await rmsDb(file(name), 1.5, 2.4, music)
}

describe('ducking mede a voz depois de efeitos, volume e mudo (como a prévia)', () => {
  it('voz audível abaixa a música', async () => {
    expect(await ducked('on.wav', duckProject())).toBeGreaterThan(9)
  })

  it('voz muda não abaixa a música', async () => {
    expect(Math.abs(await ducked('mute.wav', duckProject(() => ({ muted: true }))))).toBeLessThan(1)
  })

  it('volume 0 não abaixa a música', async () => {
    expect(Math.abs(await ducked('zero.wav', duckProject(() => ({ volume: 0 }))))).toBeLessThan(1)
  })

  it('volume tão baixo que fica abaixo de −40 dBFS não abaixa a música', async () => {
    expect(Math.abs(await ducked('low.wav', duckProject(() => ({ volume: 0.02 }))))).toBeLessThan(1)
  })

  it('os efeitos da trilha de voz contam (EQ que corta a voz)', async () => {
    const p = duckProject((v) => ({ volume: 0.1, fx: { ...v.fx, eq: { low: 0, mid: 0, high: 0 } } }))
    expect(await ducked('eq-off.wav', p)).toBeGreaterThan(9)
    const cut = duckProject((v) => ({ volume: 0.1, fx: { ...v.fx, eq: { low: 0, mid: -24, high: -24 } } }))
    expect(Math.abs(await ducked('eq-on.wav', cut))).toBeLessThan(1)
  })

  it('duas trilhas que abaixam uma à outra não entram em laço', async () => {
    const p = duckProject((v) => ({ fx: { ...v.fx, duck: { enabled: true, source: 'music', depth: 6 } } }))
    await render(p, file('mutual.wav'), {}, { format: 'wav' })
    expect(fs.statSync(file('mutual.wav')).size).toBeGreaterThan(1000)
  })
})

describe('compressor igual ao DynamicsCompressorNode da prévia', () => {
  // Valores medidos no Chromium 159 (OfflineAudioContext, seno de 440 Hz, knee 6, ataque 10 ms, liberação 100 ms):
  // [limiar, razão, pico de entrada em dBFS, pico equivalente de saída em dBFS (RMS + 3,01)].
  const measured = [
    [-24, 4, -50, -40.35],
    [-24, 4, -30, -20.35],
    [-24, 4, -6, -7.34],
    [-24, 4, 0, -5.72],
    [-18, 3, -20, -13.87],
    [-18, 3, 0, -3.55],
    [-40, 10, -50, -29.58],
    [-40, 10, -12, -13.94],
    [-30, 2, -20, -15.22],
    [-10, 20, -30, -25.41],
  ]

  it.each(measured)('limiar %i dB, razão %i, entrada %i dBFS', async (threshold, ratio, level, expected) => {
    const name = `in${level}.wav`
    if (!fs.existsSync(file(name))) await wav(name, `${Math.pow(10, level / 20)}*sin(2*PI*440*t)`, 2)
    const p = emptyProject()
    const track = { ...p.tracks[1], fx: { ...p.tracks[1].fx, comp: { enabled: true, threshold, ratio } } }
    const out = file(`comp_${threshold}_${level}.wav`)
    await render({ ...p, tracks: [track], media: { a: { ...media('a', 'audio', 2), path: file(name) } }, clips: [clip({ id: 'c', mediaId: 'a', trackId: track.id, start: 0, duration: 2 })] }, out, {}, { format: 'wav' })
    expect(Math.abs(await rmsDb(out, 1, 2) + 3.01 - expected)).toBeLessThan(1.5)
  })
})
