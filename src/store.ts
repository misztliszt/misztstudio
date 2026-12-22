import { useCallback, useReducer } from 'react'
import type { Clip, ColorAdjust, Marker, Media, Project, TextStyle, Track, TrackFx, TrackKind, VideoEffects } from './types'
import { ANIM_PROPS, defaultTransform, interpolate } from './anim'

export const uid = () => Math.random().toString(36).slice(2, 10)

/** Duração padrão de uma imagem ou texto ao ser colocado na timeline. */
export const IMAGE_DURATION = 5
const MIN_CLIP = 0.1

export const defaultFx = (): TrackFx => ({
  eq: { low: 0, mid: 0, high: 0 },
  comp: { enabled: false, threshold: -18, ratio: 3 },
  reverb: { mix: 0, decay: 2 },
  pan: 0,
  autotune: { enabled: false, key: 0, scale: 'chromatic', speed: 0.7, mix: 1 },
  transpose: 0,
  duck: { enabled: false, source: null, depth: 12 },
})

export const defaultColor = (): ColorAdjust => ({ brightness: 0, contrast: 1, saturation: 1, hue: 0, sepia: 0, lut: null })

export const defaultText = (): TextStyle => ({
  content: 'Seu texto aqui',
  font: 'Segoe UI',
  size: 96,
  color: '#ffffff',
  bold: true,
  outline: true,
  background: null,
  x: 0.5,
  y: 0.5,
  animation: 'fade',
})

const clipDefaults = (): Omit<Clip, 'id' | 'mediaId' | 'trackId' | 'start' | 'in' | 'duration'> => ({
  volume: 1,
  fadeIn: 0,
  fadeOut: 0,
  volumeKeys: [],
  transitionIn: { type: 'none', duration: 0.5 },
  transitionOut: { type: 'none', duration: 0.5 },
  color: defaultColor(),
  transform: defaultTransform(),
  effects: defaultEffects(),
  keyframes: {},
  speed: 1,
})

export const defaultEffects = (): VideoEffects => ({ blur: 0, vignette: 0, grain: 0, shake: 0, mirror: false })

export function makeTrack(kind: TrackKind, name: string, fx?: Partial<TrackFx>): Track {
  return { id: uid(), kind, name, muted: false, hidden: false, volume: 1, fx: { ...defaultFx(), ...fx } }
}

export interface Template {
  id: string
  name: string
  description: string
  build: () => Project
}

const base = (width: number, height: number, fps: number, tracks: Track[]): Project => ({ version: 1, width, height, fps, media: {}, tracks, clips: [] })

export const TEMPLATES: Template[] = [
  {
    id: 'youtube',
    name: 'YouTube 16:9',
    description: '1920×1080 · 30 fps · 2 trilhas de vídeo, 2 de áudio',
    build: () => base(1920, 1080, 30, [makeTrack('video', 'Vídeo 2'), makeTrack('video', 'Vídeo 1'), makeTrack('audio', 'Áudio 1'), makeTrack('audio', 'Música')]),
  },
  {
    id: 'vertical',
    name: 'Reels / TikTok 9:16',
    description: '1080×1920 · 30 fps · trilha de textos por cima',
    build: () => base(1080, 1920, 30, [makeTrack('video', 'Textos'), makeTrack('video', 'Vídeo 1'), makeTrack('audio', 'Música')]),
  },
  {
    id: 'square',
    name: 'Quadrado 1:1',
    description: '1080×1080 · 30 fps',
    build: () => base(1080, 1080, 30, [makeTrack('video', 'Vídeo 2'), makeTrack('video', 'Vídeo 1'), makeTrack('audio', 'Áudio 1')]),
  },
  {
    id: 'podcast',
    name: 'Podcast / entrevista',
    description: 'Vozes com EQ e compressor prontos; a música abaixa sozinha quando alguém fala',
    build: () => {
      const voice = makeTrack('audio', 'Voz 1', { eq: { low: -3, mid: 2, high: 3 }, comp: { enabled: true, threshold: -20, ratio: 4 } })
      return base(1920, 1080, 30, [
        makeTrack('video', 'Vídeo'),
        voice,
        makeTrack('audio', 'Voz 2', { eq: { low: -3, mid: 2, high: 3 }, comp: { enabled: true, threshold: -20, ratio: 4 } }),
        { ...makeTrack('audio', 'Música', { duck: { enabled: true, source: voice.id, depth: 14 } }), volume: 0.6 },
      ])
    },
  },
  {
    id: 'music',
    name: 'Clipe musical / cover',
    description: 'Trilha "Voz" com afinação automática ligada e reverb',
    build: () =>
      base(1920, 1080, 30, [
        makeTrack('video', 'Vídeo'),
        makeTrack('audio', 'Voz', {
          autotune: { enabled: true, key: 0, scale: 'major', speed: 0.8, mix: 1 },
          reverb: { mix: 0.2, decay: 2.2 },
          comp: { enabled: true, threshold: -18, ratio: 3 },
        }),
        makeTrack('audio', 'Instrumental'),
      ]),
  },
]

export function newProject(): Project {
  return TEMPLATES[0].build()
}

/** Preenche campos novos em projetos salvos por versões anteriores. */
export function normalizeProject(p: Project): Project {
  return {
    ...p,
    tracks: p.tracks.map((t) => {
      const fx = defaultFx()
      const old = (t.fx ?? {}) as Partial<TrackFx>
      return {
        ...t,
        fx: {
          eq: { ...fx.eq, ...old.eq },
          comp: { ...fx.comp, ...old.comp },
          reverb: { ...fx.reverb, ...old.reverb },
          pan: old.pan ?? 0,
          autotune: { ...fx.autotune, ...old.autotune },
          transpose: old.transpose ?? 0,
          duck: { ...fx.duck, ...old.duck },
        },
      }
    }),
    clips: p.clips.map((c) => {
      const t = defaultTransform()
      return {
        ...clipDefaults(),
        ...c,
        color: { ...defaultColor(), ...c.color },
        effects: { ...defaultEffects(), ...c.effects },
        transform: { ...t, ...c.transform, crop: { ...t.crop, ...c.transform?.crop } },
      }
    }),
  }
}

export function projectDuration(p: Project) {
  return p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0)
}

/** Duração máxima que a mídia permite a partir de `inPoint` (Infinity para imagens e textos). */
export function maxSourceDuration(media: Media | undefined, inPoint: number) {
  return !media || media.kind === 'image' ? Infinity : Math.max(0, media.duration - inPoint)
}

/** Duração máxima do clipe na timeline, considerando a velocidade. */
export function maxClipDuration(media: Media | undefined, clip: Pick<Clip, 'in' | 'speed'>) {
  return maxSourceDuration(media, clip.in) / (clip.speed || 1)
}

const shiftKeys = <T extends { t: number }>(keys: T[], by: number, scale = 1) => keys.map((k) => ({ ...k, t: (k.t - by) * scale }))

function mapKeyframes(c: Clip, fn: <T extends { t: number }>(keys: T[]) => T[]): Clip['keyframes'] {
  const out: Clip['keyframes'] = {}
  for (const p of ANIM_PROPS) if (c.keyframes[p]?.length) out[p] = fn(c.keyframes[p]!)
  return out
}

interface RetimeRange {
  /** Intervalo do tempo local do clipe original que cabe nesta parte. */
  lo: number
  hi: number
  /** Converte um tempo local do clipe original para o da parte. */
  toLocal: (k: number) => number
  duration: number
}

/** Os tempos das palavras são relativos ao início do clipe: se ele muda, andam junto. */
const shiftWords = (text: Clip['text'], by: number): Clip['text'] => (text?.words ? { ...text, words: text.words.map((w) => ({ ...w, t0: w.t0 - by, t1: w.t1 - by })) } : text)

/** Trecho da mídia (s) que o clipe usa a partir de `in`, considerando a velocidade. */
export function sourceSpan(c: Pick<Clip, 'duration' | 'speed'>) {
  return c.duration * (c.speed || 1)
}

/** Keyframes de uma parte da rampa: os que caem no trecho, mais o valor interpolado nas duas bordas. */
function retimeKeyframes(c: Clip, r: RetimeRange): Clip['keyframes'] {
  const out: Clip['keyframes'] = {}
  for (const p of ANIM_PROPS) {
    const keys = c.keyframes[p]
    if (!keys || !keys.length) continue
    const inside = keys.filter((k) => k.t > r.lo + 1e-6 && k.t < r.hi - 1e-6).map((k) => ({ ...k, t: r.toLocal(k.t) }))
    const ease = (keys.filter((k) => k.t <= r.lo + 1e-6).pop() ?? keys[0]).ease
    out[p] = [{ t: 0, v: interpolate(keys, r.lo), ease }, ...inside, { t: r.duration, v: interpolate(keys, r.hi), ease: 'linear' as const }]
  }
  return out
}

function retimeVolumeKeys(keys: Clip['volumeKeys'], r: RetimeRange): Clip['volumeKeys'] {
  if (!keys.length) return []
  const sorted = [...keys].sort((x, y) => x.t - y.t)
  const at = (t: number) => {
    if (t <= sorted[0].t) return sorted[0].v
    const last = sorted[sorted.length - 1]
    if (t >= last.t) return last.v
    const i = sorted.findIndex((k) => k.t >= t)
    const a = sorted[i - 1]
    const b = sorted[i]
    return a.v + ((b.v - a.v) * (t - a.t)) / Math.max(1e-6, b.t - a.t)
  }
  const inside = sorted.filter((k) => k.t > r.lo + 1e-6 && k.t < r.hi - 1e-6).map((k) => ({ ...k, t: r.toLocal(k.t) }))
  return [{ t: 0, v: at(r.lo) }, ...inside, { t: r.duration, v: at(r.hi) }]
}

export type Action =
  | { type: 'load'; project: Project }
  | { type: 'addMedia'; media: Media[] }
  | { type: 'updateMedia'; id: string; patch: Partial<Media> }
  | { type: 'removeMedia'; mediaId: string }
  | { type: 'addClip'; mediaId: string; trackId?: string; start: number }
  | { type: 'addText'; start: number; duration?: number; trackId?: string; text?: Partial<TextStyle> }
  | { type: 'addTexts'; trackName: string; items: { start: number; duration: number; content: string; words?: TextStyle['words'] }[]; text: Partial<TextStyle> }
  | { type: 'detachAudio'; clipId: string; media?: Media }
  | { type: 'addStems'; sourceClipId: string; items: { label: string; media: Media }[]; muteOriginal: boolean }
  | { type: 'addRecording'; start: number; video: Media | null; audio: { label: string; media: Media }[] }
  | { type: 'addDjSet'; start: number; audio: { label: string; media: Media } | null; decks: { label: string; muted: boolean; clips: Pick<Clip, 'mediaId' | 'start' | 'in' | 'duration' | 'speed' | 'volume' | 'volumeKeys'>[] }[] }
  | { type: 'updateClip'; id: string; patch: Partial<Clip> }
  | { type: 'moveClips'; ids: string[]; delta: number; /** Início original de cada clipe (para arrastar com merge: o deslocamento vale desde o começo do arrasto). */ from?: Record<string, number> }
  | { type: 'setSpeed'; id: string; speed: number }
  | { type: 'toggleMarker'; t: number }
  | { type: 'updateMarker'; id: string; patch: Partial<Marker> }
  | { type: 'removeMarker'; id: string }
  | { type: 'insertClips'; clips: Clip[] }
  | { type: 'removeClips'; ids: string[] }
  | { type: 'rippleDelete'; ids: string[] }
  | { type: 'setMagnetic'; on: boolean }
  | { type: 'freezeFrame'; clipId: string; at: number; media: Media; duration: number }
  | { type: 'replaceClipMedia'; clipId: string; media: Media; patch?: Partial<Clip> }
  | { type: 'speedRamp'; clipId: string; factors: number[] }
  | { type: 'split'; time: number; ids: string[] }
  | { type: 'trimStart'; id: string; /** Segundos de timeline cortados do começo (negativo estende). */ delta: number; /** Clipe como estava no começo do arrasto. */ from?: Clip }
  | { type: 'addTrack'; kind: TrackKind }
  | { type: 'updateTrack'; id: string; patch: Partial<Track> }
  | { type: 'removeTrack'; id: string }
  | { type: 'settings'; patch: Partial<Pick<Project, 'width' | 'height' | 'fps'>> }

function overlaps(p: Project, trackId: string, start: number, duration: number, ignore?: string) {
  return p.clips.some(
    (c) => c.trackId === trackId && c.id !== ignore && start < c.start + c.duration - 1e-6 && c.start < start + duration - 1e-6,
  )
}

/** Encontra (ou cria) uma trilha compatível e livre no intervalo pedido. */
function trackFor(p: Project, kind: TrackKind, start: number, duration: number, preferred?: string, topmost = false): [Project, string] {
  const pref = p.tracks.find((t) => t.id === preferred && t.kind === kind)
  if (pref && !overlaps(p, pref.id, start, duration)) return [p, pref.id]
  const ordered = kind === 'video' && !topmost ? [...p.tracks].reverse() : p.tracks
  const free = ordered.find((t) => t.kind === kind && !overlaps(p, t.id, start, duration))
  if (free) return [p, free.id]
  const track = nextTrack(p, kind)
  return [{ ...p, tracks: kind === 'video' ? [track, ...p.tracks] : [...p.tracks, track] }, track.id]
}

function nextTrack(p: Project, kind: TrackKind): Track {
  const count = p.tracks.filter((t) => t.kind === kind).length + 1
  return makeTrack(kind, `${kind === 'video' ? 'Vídeo' : 'Áudio'} ${count}`)
}

/** Rampas de velocidade prontas: multiplicadores da velocidade atual em partes iguais da mídia. */
export const SPEED_RAMPS: { name: string; factors: number[] }[] = [
  { name: 'Montagem', factors: [2, 2, 1.6, 0.6, 0.3, 0.3, 0.6, 1.6, 2, 2] },
  { name: 'Herói', factors: [1, 1, 0.5, 0.25, 0.25, 0.25, 0.5, 1, 1, 1] },
  { name: 'Bullet time', factors: [2, 2, 2, 0.3, 0.2, 0.2, 0.3, 2, 2, 2] },
  { name: 'Acelerar', factors: [0.5, 0.6, 0.75, 0.9, 1.1, 1.3, 1.6, 2, 2.5, 3] },
  { name: 'Desacelerar', factors: [3, 2.5, 2, 1.6, 1.3, 1.1, 0.9, 0.75, 0.6, 0.5] },
]

/** Trilha principal: a de vídeo mais embaixo (base da composição). */
export function mainTrackId(p: Project) {
  const videos = p.tracks.filter((t) => t.kind === 'video')
  return videos[videos.length - 1]?.id ?? null
}

/** Timeline magnética: na trilha principal os clipes ficam colados, a partir do zero, na ordem de início. */
function compactMain(p: Project): Project {
  const id = mainTrackId(p)
  if (!id) return p
  const main = p.clips.filter((c) => c.trackId === id).sort((a, b) => a.start - b.start)
  let t = 0
  let changed = false
  const starts = new Map<string, number>()
  for (const c of main) {
    if (Math.abs(c.start - t) > 1e-6) changed = true
    starts.set(c.id, t)
    t += c.duration
  }
  if (!changed) return p
  return { ...p, clips: p.clips.map((c) => (starts.has(c.id) ? { ...c, start: starts.get(c.id)! } : c)) }
}

export function reduce(p: Project, a: Action): Project {
  const next = reduceCore(p, a)
  return next.magnetic && next !== p ? compactMain(next) : next
}

function reduceCore(p: Project, a: Action): Project {
  switch (a.type) {
    case 'load':
      return normalizeProject(a.project)
    case 'addMedia': {
      const media = { ...p.media }
      for (const m of a.media) media[m.id] = m
      return { ...p, media }
    }
    case 'updateMedia': {
      const m = p.media[a.id]
      if (!m) return p
      return { ...p, media: { ...p.media, [a.id]: { ...m, ...a.patch } } }
    }
    case 'removeMedia': {
      const media = { ...p.media }
      delete media[a.mediaId]
      return { ...p, media, clips: p.clips.filter((c) => c.mediaId !== a.mediaId) }
    }
    case 'addClip': {
      const m = p.media[a.mediaId]
      if (!m) return p
      const duration = m.kind === 'image' ? IMAGE_DURATION : m.duration
      const [next, trackId] = trackFor(p, m.kind === 'audio' ? 'audio' : 'video', a.start, duration, a.trackId)
      const clip: Clip = { ...clipDefaults(), id: uid(), mediaId: m.id, trackId, start: Math.max(0, a.start), in: 0, duration }
      return { ...next, clips: [...next.clips, clip] }
    }
    case 'addText': {
      const duration = a.duration ?? 3
      const [next, trackId] = trackFor(p, 'video', a.start, duration, a.trackId, true)
      const clip: Clip = { ...clipDefaults(), id: uid(), mediaId: null, trackId, start: Math.max(0, a.start), in: 0, duration, text: { ...defaultText(), ...a.text } }
      return { ...next, clips: [...next.clips, clip] }
    }
    case 'addTexts': {
      const track = makeTrack('video', a.trackName)
      const clips: Clip[] = a.items.map((it) => ({
        ...clipDefaults(),
        id: uid(),
        mediaId: null,
        trackId: track.id,
        start: it.start,
        in: 0,
        duration: Math.max(MIN_CLIP, it.duration),
        text: { ...defaultText(), ...a.text, content: it.content, words: it.words },
      }))
      return { ...p, tracks: [track, ...p.tracks], clips: [...p.clips, ...clips] }
    }
    case 'detachAudio': {
      // Copia o áudio do clipe de vídeo para uma trilha de áudio, no mesmo ponto, e silencia o vídeo.
      const source = p.clips.find((c) => c.id === a.clipId)
      const m = source?.mediaId ? p.media[source.mediaId] : undefined
      if (!source || !m || m.kind !== 'video' || !m.hasAudio || source.audioDetached) return p
      const [next, trackId] = trackFor(p, 'audio', source.start, source.duration)
      // Com `a.media` (áudio já processado do trecho usado), o clipe novo começa no início desse arquivo.
      const audio: Clip = {
        ...clipDefaults(),
        id: uid(),
        mediaId: a.media ? a.media.id : m.id,
        trackId,
        start: source.start,
        in: a.media ? 0 : source.in,
        duration: source.duration,
        volume: source.volume,
        fadeIn: source.fadeIn,
        fadeOut: source.fadeOut,
        volumeKeys: source.volumeKeys,
        speed: source.speed,
      }
      return {
        ...next,
        media: a.media ? { ...next.media, [a.media.id]: a.media } : next.media,
        clips: [...next.clips.map((c) => (c.id === source.id ? { ...c, audioDetached: true, volume: 0, fadeIn: 0, fadeOut: 0, volumeKeys: [] } : c)), audio],
      }
    }
    case 'addStems': {
      // Uma trilha de áudio por faixa separada, alinhada com o clipe de origem.
      const source = p.clips.find((c) => c.id === a.sourceClipId)
      if (!source) return p
      const media = { ...p.media }
      const tracks: Track[] = []
      const clips: Clip[] = []
      // A faixa separada tem o trecho de mídia do clipe: toca na mesma velocidade para ocupar o mesmo tempo.
      const speed = source.speed || 1
      for (const { label, media: m } of a.items) {
        media[m.id] = m
        const track = makeTrack('audio', label)
        tracks.push(track)
        const duration = m.duration ? Math.min(source.duration, m.duration / speed) : source.duration
        clips.push({ ...clipDefaults(), id: uid(), mediaId: m.id, trackId: track.id, start: source.start, in: 0, duration, speed })
      }
      const sourceIndex = p.tracks.findIndex((t) => t.id === source.trackId)
      const at = p.tracks[sourceIndex]?.kind === 'audio' ? sourceIndex + 1 : p.tracks.length
      return {
        ...p,
        media,
        tracks: [...p.tracks.slice(0, at), ...tracks, ...p.tracks.slice(at)],
        clips: [...p.clips.map((c) => (c.id === source.id && a.muteOriginal ? { ...c, volume: 0 } : c)), ...clips],
      }
    }
    case 'addRecording': {
      // Gravação de tela: o vídeo numa trilha livre e cada áudio (sistema, microfone) na sua própria trilha.
      let next: Project = { ...p, media: { ...p.media } }
      const clips: Clip[] = []
      if (a.video) {
        next.media[a.video.id] = a.video
        const [withTrack, trackId] = trackFor(next, 'video', a.start, a.video.duration)
        next = withTrack
        clips.push({ ...clipDefaults(), id: uid(), mediaId: a.video.id, trackId, start: a.start, in: 0, duration: a.video.duration })
      }
      const tracks: Track[] = []
      for (const { label, media: m } of a.audio) {
        next.media[m.id] = m
        const track = makeTrack('audio', label)
        tracks.push(track)
        clips.push({ ...clipDefaults(), id: uid(), mediaId: m.id, trackId: track.id, start: a.start, in: 0, duration: m.duration })
      }
      return { ...next, tracks: [...next.tracks, ...tracks], clips: [...next.clips, ...clips] }
    }
    case 'addDjSet': {
      // Set do modo DJ: o áudio gravado numa trilha e, se pedido, os clipes de cada deck em trilhas próprias.
      const media = { ...p.media }
      const tracks: Track[] = []
      const clips: Clip[] = []
      if (a.audio) {
        media[a.audio.media.id] = a.audio.media
        const track = makeTrack('audio', a.audio.label)
        tracks.push(track)
        clips.push({ ...clipDefaults(), id: uid(), mediaId: a.audio.media.id, trackId: track.id, start: a.start, in: 0, duration: a.audio.media.duration })
      }
      for (const d of a.decks) {
        if (!d.clips.length) continue
        const track = { ...makeTrack('audio', d.label), muted: d.muted }
        tracks.push(track)
        for (const c of d.clips) if (media[c.mediaId!]) clips.push({ ...clipDefaults(), ...c, id: uid(), trackId: track.id })
      }
      if (!clips.length) return p
      return { ...p, media, tracks: [...p.tracks, ...tracks], clips: [...p.clips, ...clips] }
    }
    case 'updateClip': {
      const clip = p.clips.find((c) => c.id === a.id)
      if (!clip) return p
      const updated = { ...clip, ...a.patch }
      updated.start = Math.max(0, updated.start)
      updated.duration = Math.max(MIN_CLIP, updated.duration)
      // Na trilha principal magnética a sobreposição é resolvida pela compactação (reordena).
      const magneticMain = p.magnetic && updated.trackId === mainTrackId(p)
      if (!magneticMain && overlaps(p, updated.trackId, updated.start, updated.duration, clip.id)) return p
      return { ...p, clips: p.clips.map((c) => (c.id === a.id ? updated : c)) }
    }
    case 'moveClips': {
      // Move vários clipes juntos (mesmo deslocamento, cada um na sua trilha). Tudo ou nada: se algum
      // bater num clipe que não faz parte da seleção, nada se move.
      const sel = p.clips.filter((c) => a.ids.includes(c.id))
      if (!sel.length) return p
      const startOf = (c: Clip) => a.from?.[c.id] ?? c.start
      const delta = Math.max(a.delta, -Math.min(...sel.map(startOf)))
      const moved = new Map(sel.map((c) => [c.id, { ...c, start: startOf(c) + delta }]))
      if (sel.every((c) => Math.abs(moved.get(c.id)!.start - c.start) < 1e-9)) return p
      const main = p.magnetic ? mainTrackId(p) : null
      const others = p.clips.filter((c) => !moved.has(c.id))
      for (const m of moved.values()) {
        if (m.trackId === main) continue
        if (others.some((o) => o.trackId === m.trackId && m.start < o.start + o.duration - 1e-6 && o.start < m.start + m.duration - 1e-6)) return p
      }
      return { ...p, clips: p.clips.map((c) => moved.get(c.id) ?? c) }
    }
    case 'rippleDelete': {
      // Remove e puxa para a esquerda o que vem depois, na mesma trilha, fechando os buracos.
      const removed = p.clips.filter((c) => a.ids.includes(c.id))
      if (!removed.length) return p
      const clips = p.clips
        .filter((c) => !a.ids.includes(c.id))
        .map((c) => {
          const shift = removed.filter((r) => r.trackId === c.trackId && r.start + r.duration <= c.start + 1e-6).reduce((s, r) => s + r.duration, 0)
          return shift ? { ...c, start: Math.max(0, c.start - shift) } : c
        })
      return { ...p, clips }
    }
    case 'setMagnetic':
      return { ...p, magnetic: a.on }
    case 'freezeFrame': {
      // Divide o clipe no cursor e insere uma imagem parada, empurrando o resto da trilha.
      const clip = p.clips.find((c) => c.id === a.clipId)
      if (!clip) return p
      // Perto demais da borda a divisão não acontece e o quadro congelado ficaria por cima do clipe.
      if (a.at - clip.start <= MIN_CLIP || a.at >= clip.start + clip.duration - MIN_CLIP) return p
      let next = reduce(p, { type: 'split', time: a.at, ids: [clip.id] })
      const media = { ...next.media, [a.media.id]: a.media }
      const shifted = next.clips.map((c) => (c.trackId === clip.trackId && c.start >= a.at - 1e-6 ? { ...c, start: c.start + a.duration } : c))
      const freeze: Clip = {
        ...clipDefaults(),
        id: uid(),
        mediaId: a.media.id,
        trackId: clip.trackId,
        start: a.at,
        in: 0,
        duration: a.duration,
        transform: { ...clip.transform, crop: { ...clip.transform.crop } },
        color: { ...clip.color },
      }
      next = { ...next, media, clips: [...shifted, freeze] }
      return next
    }
    case 'replaceClipMedia': {
      // Troca a mídia do clipe (ex.: versão invertida ou com ruído removido), mantendo posição e efeitos.
      const clip = p.clips.find((c) => c.id === a.clipId)
      if (!clip) return p
      return {
        ...p,
        media: { ...p.media, [a.media.id]: a.media },
        clips: p.clips.map((c) => (c.id === clip.id ? { ...c, mediaId: a.media.id, in: 0, ...a.patch } : c)),
      }
    }
    case 'speedRamp': {
      // Rampa de velocidade: divide o trecho em partes iguais da mídia, cada uma com uma velocidade.
      const clip = p.clips.find((c) => c.id === a.clipId)
      if (!clip) return p
      const base = clip.speed || 1
      const src = clip.duration * base
      const seg = src / a.factors.length
      let t = clip.start
      const parts: Clip[] = a.factors.map((f, i) => {
        const speed = Math.min(4, Math.max(0.25, base * f))
        // Os keyframes seguem a mídia: cada parte fica com os que caem no seu trecho (com o valor nas bordas).
        const range = { lo: (i * seg) / base, hi: ((i + 1) * seg) / base, toLocal: (k: number) => (k * base - i * seg) / speed, duration: seg / speed }
        const part: Clip = {
          ...clip,
          id: i === 0 ? clip.id : uid(),
          start: t,
          in: clip.in + i * seg,
          duration: seg / speed,
          speed,
          keyframes: retimeKeyframes(clip, range),
          volumeKeys: retimeVolumeKeys(clip.volumeKeys, range),
          fadeIn: i === 0 ? clip.fadeIn : 0,
          fadeOut: i === a.factors.length - 1 ? clip.fadeOut : 0,
          transitionIn: i === 0 ? clip.transitionIn : { ...clip.transitionIn, type: 'none' },
          transitionOut: i === a.factors.length - 1 ? clip.transitionOut : { ...clip.transitionOut, type: 'none' },
        }
        t += part.duration
        return part
      })
      const delta = t - (clip.start + clip.duration)
      const rest = p.clips
        .filter((c) => c.id !== clip.id)
        .map((c) => (c.trackId === clip.trackId && c.start >= clip.start + clip.duration - 1e-6 ? { ...c, start: Math.max(0, c.start + delta) } : c))
      return { ...p, clips: [...rest, ...parts] }
    }
    case 'toggleMarker': {
      // Um marcador no instante (±0,05 s) é removido; senão, cria um novo.
      const markers = p.markers ?? []
      const near = markers.find((m) => Math.abs(m.t - a.t) < 0.05)
      if (near) return { ...p, markers: markers.filter((m) => m !== near) }
      const colors = ['#f5b544', '#2bd3c0', '#ec5c9b', '#4f7cff', '#a46bff']
      const marker: Marker = { id: uid(), t: Math.max(0, a.t), label: `Marcador ${markers.length + 1}`, color: colors[markers.length % colors.length] }
      return { ...p, markers: [...markers, marker].sort((x, y) => x.t - y.t) }
    }
    case 'updateMarker':
      return { ...p, markers: (p.markers ?? []).map((m) => (m.id === a.id ? { ...m, ...a.patch } : m)).sort((x, y) => x.t - y.t) }
    case 'removeMarker':
      return { ...p, markers: (p.markers ?? []).filter((m) => m.id !== a.id) }
    case 'setSpeed': {
      // Mantém o mesmo trecho da mídia: a duração na timeline muda na proporção inversa
      // e os clipes seguintes da trilha andam junto (como na rampa de velocidade).
      const clip = p.clips.find((c) => c.id === a.id)
      if (!clip) return p
      const speed = Math.min(4, Math.max(0.25, a.speed))
      const ratio = (clip.speed || 1) / speed
      const duration = Math.max(MIN_CLIP, clip.duration * ratio)
      const end = clip.start + clip.duration
      const delta = duration - clip.duration
      const scaled: Clip = {
        ...clip,
        speed,
        duration,
        keyframes: mapKeyframes(clip, (keys) => shiftKeys(keys, 0, ratio)),
        volumeKeys: shiftKeys(clip.volumeKeys, 0, ratio),
      }
      const clips = p.clips.map((c) => {
        if (c.id === clip.id) return scaled
        return c.trackId === clip.trackId && c.start >= end - 1e-6 ? { ...c, start: Math.max(0, c.start + delta) } : c
      })
      return { ...p, clips }
    }
    case 'insertClips': {
      // Cola/duplica: tenta a trilha original; se estiver ocupada, usa outra livre do mesmo tipo.
      let next = p
      const placed: Clip[] = []
      for (const c of a.clips) {
        // Clipe de mídia cuja mídia foi removida do projeto não pode ser colado (ficaria invisível e quebraria a exportação).
        if (!c.text && (!c.mediaId || !p.media[c.mediaId])) continue
        const kind = p.tracks.find((t) => t.id === c.trackId)?.kind ?? (c.mediaId && p.media[c.mediaId]?.kind === 'audio' ? 'audio' : 'video')
        const busy = (q: Project, trackId: string) => overlaps(q, trackId, c.start, c.duration) || placed.some((o) => o.trackId === trackId && c.start < o.start + o.duration - 1e-6 && o.start < c.start + c.duration - 1e-6)
        let trackId = c.trackId
        if (!next.tracks.some((t) => t.id === trackId) || busy(next, trackId)) {
          const free = next.tracks.find((t) => t.kind === kind && !busy(next, t.id))
          if (free) trackId = free.id
          else {
            const track = nextTrack(next, kind)
            next = { ...next, tracks: kind === 'video' ? [track, ...next.tracks] : [...next.tracks, track] }
            trackId = track.id
          }
        }
        placed.push({ ...c, trackId, start: Math.max(0, c.start) })
      }
      return { ...next, clips: [...next.clips, ...placed] }
    }
    case 'removeClips':
      return { ...p, clips: p.clips.filter((c) => !a.ids.includes(c.id)) }
    case 'split': {
      const clips: Clip[] = []
      for (const c of p.clips) {
        const offset = a.time - c.start
        if (a.ids.includes(c.id) && offset > MIN_CLIP && offset < c.duration - MIN_CLIP) {
          // Cada metade fica só com a transição/fade do seu lado e com os keyframes que lhe cabem.
          const keysA = retimeVolumeKeys(c.volumeKeys, { lo: 0, hi: offset, toLocal: (k) => k, duration: offset })
          const keysB = retimeVolumeKeys(c.volumeKeys, { lo: offset, hi: c.duration, toLocal: (k) => k - offset, duration: c.duration - offset })
          clips.push({ ...c, duration: offset, fadeOut: 0, transitionOut: { ...c.transitionOut, type: 'none' }, volumeKeys: keysA })
          clips.push({
            ...c,
            id: uid(),
            start: a.time,
            in: c.mediaId ? c.in + offset * (c.speed || 1) : 0,
            duration: c.duration - offset,
            fadeIn: 0,
            transitionIn: { ...c.transitionIn, type: 'none' },
            volumeKeys: keysB,
            // Mantém todos os keyframes (deslocados) para a animação continuar sem salto.
            keyframes: mapKeyframes(c, (keys) => shiftKeys(keys, offset)),
            text: shiftWords(c.text, offset),
          })
        } else {
          clips.push(c)
        }
      }
      return { ...p, clips }
    }
    case 'trimStart': {
      const clip = p.clips.find((c) => c.id === a.id)
      if (!clip) return p
      // Sempre a partir do original: recalcular sobre o resultado anterior perderia os pontos já cortados.
      const from = a.from ?? clip
      const speed = from.speed || 1
      const media = from.mediaId ? p.media[from.mediaId] : undefined
      const free = !media || media.kind === 'image'
      let delta = free ? a.delta : Math.max(a.delta, -from.in / speed)
      delta = Math.max(Math.min(delta, from.duration - MIN_CLIP), -from.start)
      const duration = from.duration - delta
      const trimmed: Clip = {
        ...clip,
        start: from.start + delta,
        duration,
        in: free ? 0 : Math.max(0, from.in + delta * speed),
        keyframes: mapKeyframes(from, (keys) => shiftKeys(keys, delta)),
        volumeKeys: Math.abs(delta) < 1e-9 ? from.volumeKeys : retimeVolumeKeys(from.volumeKeys, { lo: delta, hi: from.duration, toLocal: (k) => k - delta, duration }),
        text: shiftWords(from.text, delta),
      }
      const magneticMain = p.magnetic && trimmed.trackId === mainTrackId(p)
      if (!magneticMain && overlaps(p, trimmed.trackId, trimmed.start, trimmed.duration, clip.id)) return p
      return { ...p, clips: p.clips.map((c) => (c.id === clip.id ? trimmed : c)) }
    }
    case 'addTrack': {
      const track = nextTrack(p, a.kind)
      return { ...p, tracks: a.kind === 'video' ? [track, ...p.tracks] : [...p.tracks, track] }
    }
    case 'updateTrack':
      return { ...p, tracks: p.tracks.map((t) => (t.id === a.id ? { ...t, ...a.patch } : t)) }
    case 'removeTrack':
      return {
        ...p,
        // O ducking que usava esta trilha como voz é desligado (senão a música ficaria abaixada para sempre).
        tracks: p.tracks.filter((t) => t.id !== a.id).map((t) => (t.fx.duck.source === a.id ? { ...t, fx: { ...t.fx, duck: { ...t.fx.duck, enabled: false, source: null } } } : t)),
        clips: p.clips.filter((c) => c.trackId !== a.id),
      }
    case 'settings':
      return { ...p, ...a.patch }
  }
}

/** Nome curto de cada ação, mostrado no histórico de desfazer. */
export function actionLabel(a: Action, p: Project): string {
  switch (a.type) {
    case 'load':
      return 'Projeto aberto'
    case 'addMedia':
      return a.media.length > 1 ? `Importar ${a.media.length} mídias` : `Importar ${a.media[0]?.name ?? 'mídia'}`
    case 'updateMedia':
      return 'Mídia atualizada'
    case 'removeMedia':
      return `Remover ${p.media[a.mediaId]?.name ?? 'mídia'}`
    case 'addClip':
      return `Adicionar ${p.media[a.mediaId]?.name ?? 'clipe'}`
    case 'addText':
      return 'Adicionar texto'
    case 'addTexts':
      return `Adicionar ${a.trackName.toLowerCase()}`
    case 'detachAudio':
      return 'Separar áudio do vídeo'
    case 'addStems':
      return 'Separar voz e instrumentos'
    case 'addRecording':
      return 'Gravação de tela'
    case 'addDjSet':
      return 'Set de DJ'
    case 'updateClip': {
      const k = Object.keys(a.patch)
      const has = (...names: string[]) => names.some((n) => k.includes(n))
      if (has('text')) return 'Editar texto'
      if (has('start', 'trackId')) return 'Mover clipe'
      if (has('duration', 'in')) return 'Aparar clipe'
      if (has('transform', 'keyframes')) return 'Transformar'
      if (has('color')) return 'Cor'
      if (has('effects')) return 'Efeitos'
      if (has('transitionIn', 'transitionOut')) return 'Transição'
      if (has('volume', 'volumeKeys', 'fadeIn', 'fadeOut')) return 'Volume do clipe'
      return 'Editar clipe'
    }
    case 'moveClips':
      return a.ids.length > 1 ? `Mover ${a.ids.length} clipes` : 'Mover clipe'
    case 'setSpeed':
      return `Velocidade ${String(Math.round(a.speed * 100) / 100).replace('.', ',')}×`
    case 'toggleMarker':
    case 'updateMarker':
    case 'removeMarker':
      return 'Marcador'
    case 'insertClips':
      return a.clips.length > 1 ? `Colar ${a.clips.length} clipes` : 'Colar clipe'
    case 'removeClips':
      return a.ids.length > 1 ? `Excluir ${a.ids.length} clipes` : 'Excluir clipe'
    case 'rippleDelete':
      return 'Excluir fechando o buraco'
    case 'setMagnetic':
      return a.on ? 'Ligar timeline magnética' : 'Desligar timeline magnética'
    case 'freezeFrame':
      return 'Congelar quadro'
    case 'replaceClipMedia':
      return 'Processar clipe'
    case 'speedRamp':
      return 'Rampa de velocidade'
    case 'split':
      return 'Dividir'
    case 'trimStart':
      return 'Aparar clipe'
    case 'addTrack':
      return a.kind === 'video' ? 'Nova trilha de vídeo' : 'Nova trilha de áudio'
    case 'updateTrack': {
      const k = Object.keys(a.patch)
      const name = p.tracks.find((t) => t.id === a.id)?.name ?? 'trilha'
      if (k.includes('muted')) return a.patch.muted ? `Silenciar ${name}` : `Ativar som de ${name}`
      if (k.includes('hidden')) return a.patch.hidden ? `Ocultar ${name}` : `Mostrar ${name}`
      if (k.includes('name')) return 'Renomear trilha'
      if (k.includes('volume')) return `Volume de ${name}`
      if (k.includes('fx')) return `Efeitos de ${name}`
      return `Editar ${name}`
    }
    case 'removeTrack':
      return 'Remover trilha'
    case 'settings':
      return 'Formato do projeto'
  }
}

/** Um estado do histórico, com o nome da ação que o criou. */
export interface HistoryEntry {
  project: Project
  label: string
  at: number
}

export interface History {
  past: HistoryEntry[]
  present: Project
  presentLabel: string
  presentAt: number
  future: HistoryEntry[]
}

type HistoryAction = { type: 'do'; action: Action; merge?: boolean } | { type: 'undo' } | { type: 'redo' } | { type: 'checkpoint' } | { type: 'jump'; index: number }

const LIMIT = 200

export const initialHistory = (project: Project, label = 'Projeto novo'): History => ({ past: [], present: project, presentLabel: label, presentAt: Date.now(), future: [] })

/** Todos os estados em ordem (passado, atual, futuro) e o índice do atual. */
export function historyEntries(h: History) {
  const entries: HistoryEntry[] = [...h.past, { project: h.present, label: h.presentLabel, at: h.presentAt }, ...h.future]
  return { entries, current: h.past.length }
}

export function historyReducer(h: History, a: HistoryAction): History {
  const presentEntry = (): HistoryEntry => ({ project: h.present, label: h.presentLabel, at: h.presentAt })
  switch (a.type) {
    case 'undo': {
      if (!h.past.length) return h
      const prev = h.past[h.past.length - 1]
      return { past: h.past.slice(0, -1), present: prev.project, presentLabel: prev.label, presentAt: prev.at, future: [presentEntry(), ...h.future] }
    }
    case 'redo': {
      if (!h.future.length) return h
      const next = h.future[0]
      return { past: [...h.past, presentEntry()], present: next.project, presentLabel: next.label, presentAt: next.at, future: h.future.slice(1) }
    }
    case 'jump': {
      const { entries, current } = historyEntries(h)
      if (a.index === current || a.index < 0 || a.index >= entries.length) return h
      const target = entries[a.index]
      return { past: entries.slice(0, a.index), present: target.project, presentLabel: target.label, presentAt: target.at, future: entries.slice(a.index + 1) }
    }
    case 'checkpoint':
      // O nome vem da primeira mudança aplicada com `merge` logo depois (ex.: arrastar um clipe).
      return { past: [...h.past, presentEntry()].slice(-LIMIT), present: h.present, presentLabel: '', presentAt: Date.now(), future: [] }
    case 'do': {
      const next = reduce(h.present, a.action)
      if (next === h.present) return h
      const label = actionLabel(a.action, h.present)
      // `merge` aplica a mudança sem nova entrada (ex.: arrastar um clipe após um checkpoint).
      if (a.merge) return { ...h, present: next, presentLabel: h.presentLabel || label, presentAt: Date.now(), future: [] }
      if (a.action.type === 'load') return initialHistory(next, 'Projeto aberto')
      // Proxies não são uma edição do usuário: não entram no histórico.
      if (a.action.type === 'updateMedia') {
        const action = a.action
        const apply = (e: HistoryEntry) => ({ ...e, project: reduce(e.project, action) })
        return { ...h, past: h.past.map(apply), present: next, future: h.future.map(apply) }
      }
      return { past: [...h.past, presentEntry()].slice(-LIMIT), present: next, presentLabel: label, presentAt: Date.now(), future: [] }
    }
  }
}

export function useProject() {
  const [h, send] = useReducer(historyReducer, undefined, () => initialHistory(newProject()))
  const dispatch = useCallback((action: Action, merge = false) => send({ type: 'do', action, merge }), [])
  const undo = useCallback(() => send({ type: 'undo' }), [])
  const redo = useCallback(() => send({ type: 'redo' }), [])
  const checkpoint = useCallback(() => send({ type: 'checkpoint' }), [])
  const jump = useCallback((index: number) => send({ type: 'jump', index }), [])
  return { project: h.present, history: h, dispatch, undo, redo, checkpoint, jump, canUndo: h.past.length > 0, canRedo: h.future.length > 0 }
}
