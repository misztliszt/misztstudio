// Converte o projeto da timeline em comandos do FFmpeg.
// Camadas de vídeo: a primeira trilha da lista fica por cima (como no CapCut).
// Áudio: cada trilha passa pela mesma cadeia da prévia
//   [afinação/transposição] → EQ → compressor → pan → (seco + reverb) → volume → master.

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { isLocalPath } = require('./security.cjs')
const { runDsp } = require('./dsp-tasks.cjs')
const { makeReverbIR } = require('../src/dsp/reverb-ir.js')

const SR = 48000
const TEXT_ANIM = 0.4 // igual a src/text.ts
const SLIDE_DISTANCE = 0.06

const n = (v) => Number(v).toFixed(4)

class Inputs {
  constructor() {
    this.args = []
    this.count = 0
  }
  add(...args) {
    this.args.push(...args)
    return this.count++
  }
}

/** Expressão de volume (volume × envelope por keyframes) em função de t local do clipe. */
function volumeExpr(clip, trackVolume = 1) {
  const keys = [...(clip.volumeKeys || [])].sort((a, b) => a.t - b.t)
  const base = clip.volume * trackVolume
  if (!keys.length) return n(base)
  let expr = n(keys[keys.length - 1].v)
  for (let i = keys.length - 1; i >= 1; i--) {
    const a = keys[i - 1]
    const b = keys[i]
    const lerp = `${n(a.v)}+(${n(b.v - a.v)})*(t-${n(a.t)})/${n(Math.max(1e-6, b.t - a.t))}`
    expr = `if(lt(t,${n(b.t)}),${lerp},${expr})`
  }
  expr = `if(lt(t,${n(keys[0].t)}),${n(keys[0].v)},${expr})`
  return `${n(base)}*(${expr})`
}

/** Velocidade válida: número finito e positivo (projeto corrompido não pode travar o laço de atempo). */
function safeSpeed(speed) {
  const s = Number(speed)
  return Number.isFinite(s) && s > 0 ? Math.min(100, Math.max(0.01, s)) : 1
}

/** Cadeia de atempo para qualquer velocidade (cada estágio aceita 0,5–2; o tom é preservado). */
function atempoChain(speed) {
  const parts = []
  let s = safeSpeed(speed)
  while (s > 2) {
    parts.push('atempo=2')
    s /= 2
  }
  while (s < 0.5) {
    parts.push('atempo=0.5')
    s /= 0.5
  }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${n(s)}`)
  return parts
}

const even = (v) => Math.max(2, Math.round(v / 2) * 2)

/** Largura/altura e fps vêm do projeto (arquivo editável): só valores numéricos dentro de limites razoáveis entram no filtro. */
const safeDim = (v, fallback) => {
  const x = Math.round(Number(v))
  return Number.isFinite(x) && x >= 2 && x <= 16384 ? x : fallback
}
const safeFps = (v) => {
  const x = Number(v)
  return Number.isFinite(x) && x >= 1 && x <= 240 ? x : 30
}
/** Identificador usado em nome de arquivo ou de rótulo: só letras, números, hífen e sublinhado. */
const safeId = (id) => String(id).replace(/[^\w-]/g, '_')

/**
 * Argumentos do grafo de filtros. O Windows limita a linha de comando (~32 mil caracteres):
 * grafos longos vão para um arquivo (-filter_complex_script).
 */
const INLINE_FILTER_LIMIT = 6000
function filterArgs(filters, workDir, name) {
  const graph = filters.join(';')
  if (graph.length <= INLINE_FILTER_LIMIT || !workDir) return ['-filter_complex', graph]
  fs.mkdirSync(workDir, { recursive: true })
  const file = path.join(workDir, name + '.ffgraph')
  fs.writeFileSync(file, graph, 'utf8')
  return ['-filter_complex_script', file]
}

/** Resolução de saída pedida: só inteiros razoáveis (par, como o codificador exige); 0 = a do projeto. */
const safeResolution = (v) => (Number.isInteger(v) && v >= 2 && v <= 8640 ? even(v) : 0)

/**
 * Limites de cada chamada do FFmpeg. No Windows a linha de comando tem ~32 mil caracteres e cada
 * entrada (-i) vai nela; além disso, cada entrada é um decodificador aberto (memória). Passando
 * disso, a exportação é feita em lotes.
 */
const MAX_BATCH_INPUTS = 48
const MAX_VIDEO_INPUT_CHARS = 16000
const MAX_AUDIO_INPUT_CHARS = 8000
const MAX_MIXDOWN_INPUT_CHARS = 24000
// Cada argumento custa o seu tamanho mais o espaço e as aspas.
const argsLength = (args) => args.reduce((sum, a) => sum + String(a).length + 3, 0)
const overLimit = (count, args, maxChars) => count > MAX_BATCH_INPUTS || argsLength(args) > maxChars

/** Divide a lista em lotes que cabem numa chamada do FFmpeg. */
function splitBatches(items, argsOf) {
  const batches = []
  let batch = []
  let args = []
  for (const item of items) {
    const next = argsOf(item)
    if (batch.length && overLimit(batch.length + 1, [...args, ...next], MAX_AUDIO_INPUT_CHARS)) {
      batches.push(batch)
      batch = []
      args = []
    }
    batch.push(item)
    args.push(...next)
  }
  if (batch.length) batches.push(batch)
  return batches
}

/**
 * Expressão de uma propriedade animada em função de `tv` (tempo local do clipe).
 * Mesmas curvas de src/anim.ts: linear, suave (smoothstep) e segurar.
 */
function animExpr(keys, base, tv) {
  if (!keys || !keys.length) return n(base)
  const ks = [...keys].sort((a, b) => a.t - b.t)
  let expr = n(ks[ks.length - 1].v)
  for (let i = ks.length - 1; i >= 1; i--) {
    const a = ks[i - 1]
    const b = ks[i]
    const p = `clip((${tv}-${n(a.t)})/${n(Math.max(1e-6, b.t - a.t))},0,1)`
    const e = a.ease === 'hold' ? '0' : a.ease === 'ease' ? `(${p})*(${p})*(3-2*(${p}))` : p
    expr = `if(lt(${tv},${n(b.t)}),${n(a.v)}+(${n(b.v - a.v)})*${e},${expr})`
  }
  return `if(lt(${tv},${n(ks[0].t)}),${n(ks[0].v)},${expr})`
}

function clipAudioFilter(source, clip, label) {
  const parts = [`${source}asetpts=PTS-STARTPTS`, `aresample=${SR}`, ...atempoChain(clip.speed || 1), 'aformat=sample_fmts=fltp:channel_layouts=stereo', `volume='${volumeExpr(clip)}':eval=frame`]
  if (clip.fadeIn > 0) parts.push(`afade=t=in:st=0:d=${n(clip.fadeIn)}`)
  if (clip.fadeOut > 0) parts.push(`afade=t=out:st=${n(Math.max(0, clip.duration - clip.fadeOut))}:d=${n(clip.fadeOut)}`)
  // Garante a duração exata do clipe mesmo se a mídia acabar antes.
  parts.push(`apad=whole_dur=${n(clip.duration)}`, `atrim=0:${n(clip.duration)}`)
  const delay = Math.round(clip.start * 1000)
  parts.push(`adelay=delays=${delay}:all=1`)
  return parts.join(',') + `[${label}]`
}

function audioClipsOf(project, trackId) {
  return project.clips.filter((c) => {
    if (c.trackId !== trackId || !c.mediaId || c.duration <= 0 || c.audioDetached) return false
    const m = project.media[c.mediaId]
    return m && m.kind !== 'image' && m.hasAudio
  })
}

/** Arquivo de mídia do projeto: precisa ser um caminho local (nunca uma URL nem um protocolo do FFmpeg). */
function localMediaPath(media) {
  if (!isLocalPath(media.path)) throw new Error(`Caminho de mídia inválido: ${String(media.path).slice(0, 80)}`)
  return media.path
}

function clipInputArgs(clip, media) {
  // Trecho da mídia de origem: a duração na timeline vezes a velocidade.
  // VP9 com transparência só mantém o alfa com o decodificador libvpx.
  const decoder = media.alpha ? ['-c:v', 'libvpx-vp9'] : []
  return ['-ss', n(clip.in), '-t', n(clip.duration * (clip.speed || 1)), ...decoder, '-i', localMediaPath(media)]
}

const addClipInput = (inputs, clip, media) => inputs.add(...clipInputArgs(clip, media))

const clipLabel = (clip, i) => `c${safeId(clip.id).replace(/_/g, '')}_${i}`

function mixLabels(filters, labels, out) {
  if (labels.length === 1) filters.push(`${labels[0]}anull[${out}]`)
  else filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest[${out}]`)
}

/** Mixa as trilhas indicadas (sem efeitos de trilha) num rótulo de saída. */
function mixClips(project, inputs, filters, clips, out) {
  const labels = []
  for (const clip of clips) {
    const i = addClipInput(inputs, clip, project.media[clip.mediaId])
    const label = clipLabel(clip, i)
    filters.push(clipAudioFilter(`[${i}:a]`, clip, label))
    labels.push(`[${label}]`)
  }
  mixLabels(filters, labels, out)
}

/**
 * Escapa um caminho para o valor de uma opção dentro do grafo de filtros. São dois níveis
 * (opção do filtro e descrição do grafo); assim apóstrofo, vírgula e colchetes passam.
 */
const escapeGraphValue = (p) => p.replace(/\\/g, '/').replace(/[\\':]/g, '\\$&').replace(/[\\'\[\],;]/g, '\\$&')

/**
 * Como mixClips, mas sem nenhum -i: cada arquivo é lido uma vez por uma fonte `amovie` dentro do
 * grafo (que vai para um arquivo) e repartido entre os clipes. A linha de comando não cresce.
 */
function mixClipsInGraph(project, filters, clips, sampleRate, out) {
  const bySource = new Map()
  for (const clip of clips) {
    const file = localMediaPath(project.media[clip.mediaId])
    if (!bySource.has(file)) bySource.set(file, [])
    bySource.get(file).push(clip)
  }
  const labels = []
  let s = 0
  for (const [file, group] of bySource) {
    const copies = group.map((_, k) => `[m${s}_${k}]`)
    // A taxa é reduzida antes de repartir: o que fica esperando na memória é pequeno.
    filters.push(`amovie=filename=${escapeGraphValue(file)},asetpts=PTS-STARTPTS,aresample=${Math.round(sampleRate)},asplit=${group.length}${copies.join('')}`)
    group.forEach((clip, k) => {
      const label = clipLabel(clip, `${s}_${k}`)
      filters.push(clipAudioFilter(`${copies[k]}atrim=start=${n(clip.in)}:duration=${n(clip.duration * (clip.speed || 1))},`, clip, label))
      labels.push(`[${label}]`)
    })
    s++
  }
  mixLabels(filters, labels, out)
}

function writeWavFloat(file, channels) {
  const frames = channels[0].length
  const nch = channels.length
  const dataBytes = frames * nch * 4
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(3, 20) // IEEE float
  buf.writeUInt16LE(nch, 22)
  buf.writeUInt32LE(SR, 24)
  buf.writeUInt32LE(SR * nch * 4, 28)
  buf.writeUInt16LE(nch * 4, 32)
  buf.writeUInt16LE(32, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  let o = 44
  for (let f = 0; f < frames; f++) for (let c = 0; c < nch; c++, o += 4) buf.writeFloatLE(channels[c][f], o)
  fs.writeFileSync(file, buf)
}

/** Ganhos do StereoPannerNode (especificação Web Audio) como filtro pan do FFmpeg. */
function panFilter(p) {
  if (!p) return null
  const x = p <= 0 ? p + 1 : p
  const gl = Math.cos((x * Math.PI) / 2)
  const gr = Math.sin((x * Math.PI) / 2)
  if (p <= 0) return `pan=stereo|c0=c0+${n(gl)}*c1|c1=${n(gr)}*c1`
  return `pan=stereo|c0=${n(gl)}*c0|c1=c1+${n(gr)}*c0`
}

// Compressor igual ao da prévia (DynamicsCompressorNode com knee de 6 dB, src/audio.ts).
const COMP_KNEE_DB = 6
const toLinear = (db) => Math.pow(10, db / 20)
const toDb = (v) => 20 * Math.log10(v)

/**
 * A especificação Web Audio aplica um ganho de compensação automático:
 *   makeup = (1 / curva(1))^0,6, em que curva(1) é a saída da curva para um sinal de 0 dBFS.
 * A curva é a do Chromium: identidade até o limiar T; joelho exponencial de T a T+6 dB
 * (y = L + (1 − e^(−k(x−L)))/k, com L = limiar linear e k escolhido para a inclinação no fim do
 * joelho ser 1/razão); acima, reta y = y_j + (x − x_j)/razão, em dB, com x_j = T+6.
 * O `acompressor` tem o joelho centrado no limiar, então usamos o limiar T' cuja reta coincide com
 * a do Chromium: T' = (y_j − x_j/R) / (1 − 1/R). Abaixo do limiar e acima do joelho as duas curvas
 * são iguais; o detector (pico) e os tempos são uma aproximação.
 */
function compressorFilter(threshold, ratio) {
  const T = Math.min(0, Math.max(-100, Number(threshold)))
  const R = Math.min(20, Math.max(1, Number(ratio)))
  if (!Number.isFinite(T) || !Number.isFinite(R) || R <= 1.001) return null
  const L = toLinear(T)
  const xj = T + COMP_KNEE_DB
  const x1 = toLinear(xj)
  const knee = (x, k) => (x < L ? x : L + (1 - Math.exp(-k * (x - L))) / k)
  const slopeAt = (x, k) => (x < L ? 1 : (toDb(knee(x * 1.001, k)) - toDb(knee(x, k))) / (toDb(x * 1.001) - toDb(x)))
  let min = 0.1
  let max = 10000
  let k = 5
  for (let i = 0; i < 15; i++) {
    if (slopeAt(x1, k) < 1 / R) max = k
    else min = k
    k = Math.sqrt(min * max)
  }
  const yj = toDb(knee(x1, k))
  const full = xj > 0 ? toDb(knee(1, k)) : yj - xj / R
  const adjusted = (yj - xj / R) / (1 - 1 / R)
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  const linear = (v) => Number(v).toFixed(6)
  return [
    `acompressor=threshold=${linear(clamp(toLinear(adjusted), 0.000977, 1))}`,
    `ratio=${n(R)}`,
    'attack=10:release=100:detection=peak:link=maximum',
    `knee=${n(toLinear(COMP_KNEE_DB))}`,
    `makeup=${n(clamp(toLinear(-0.6 * full), 1, 64))}`,
  ].join(':')
}

function trackFxChain(fx) {
  const parts = []
  if (fx.eq.low) parts.push(`lowshelf=f=100:t=s:w=1:g=${n(fx.eq.low)}`)
  if (fx.eq.mid) parts.push(`equalizer=f=1000:t=q:w=0.7:g=${n(fx.eq.mid)}`)
  if (fx.eq.high) parts.push(`highshelf=f=8000:t=s:w=1:g=${n(fx.eq.high)}`)
  const comp = fx.comp.enabled ? compressorFilter(fx.comp.threshold, fx.comp.ratio) : null
  if (comp) parts.push(comp)
  const pan = panFilter(fx.pan)
  if (pan) parts.push(pan)
  return parts
}

/**
 * Vinheta com a curva da prévia (src/engine.ts, vignetted): gradiente radial de min(w,h)*0,25 até
 * hypot(w,h)/2, preto com opacidade de 0 a 0,85 × intensidade, só onde há imagem. Multiplica as cores
 * por uma máscara (calculada uma única vez) e mantém o canal alfa da camada. O `vignette` do FFmpeg
 * não serve: usa outra curva e descarta o alfa.
 */
function vignetteChain(i, w, h, amount) {
  const inner = `min(W,H)*0.25`
  const t = `clip((hypot(X+0.5-W/2,Y+0.5-H/2)-${inner})/(hypot(W,H)/2-${inner}),0,1)`
  const gain = `'255*(1-${n(0.85 * amount)}*${t})+0.5'`
  return (
    `format=gbrap[vi${i}];color=c=white:s=${w}x${h}:r=1:d=1,format=gbrp,geq=r=${gain}:g=${gain}:b=${gain},format=gbrap[vm${i}];` +
    `[vi${i}][vm${i}]blend=c0_mode=multiply:c1_mode=multiply:c2_mode=multiply,format=rgba`
  )
}

/** Copia a LUT para a pasta de trabalho com um nome só de letras e números. */
function safeLut(lutPath, workDir) {
  if (!isLocalPath(lutPath) || path.extname(lutPath).toLowerCase() !== '.cube') throw new Error('Arquivo de LUT inválido')
  const dest = path.join(workDir, `lut_${crypto.createHash('sha1').update(lutPath).digest('hex').slice(0, 12)}.cube`)
  if (!fs.existsSync(dest)) fs.copyFileSync(lutPath, dest)
  return dest
}

const escapeFilterPath = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")

/** PNG RGBA de 8 bits, sem entrelaçamento, do tamanho do quadro (o que a interface gera). */
function isFramePng(png, W, H) {
  return png.length > 29 && png.readUInt32BE(0) === 0x89504e47 && png.readUInt32BE(16) === W && png.readUInt32BE(20) === H && png[24] === 8 && png[25] === 6 && png[28] === 0
}

/** PNG totalmente transparente, para os intervalos entre os textos. */
function blankPng(W, H) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(W, 0)
  head.writeUInt32BE(H, 4)
  head[8] = 8
  head[9] = 6
  const pixels = zlib.deflateSync(Buffer.alloc((W * 4 + 1) * H))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

/** Lista do concat demuxer: imagens (nomes relativos à pasta da lista) com duração. */
function writeImageList(dir, frames) {
  const lines = ['ffconcat version 1.0']
  // Sem `option framerate`, o tempo de cada imagem é arredondado para 1/25 s.
  const entry = (name) => [`file '${name}'`, 'option framerate 1000']
  for (const f of frames) lines.push(...entry(f.name), `duration ${n(f.duration)}`)
  lines.push(...entry(frames[frames.length - 1].name)) // o último arquivo repetido aplica a última duração
  const list = path.join(dir, 'list.txt')
  fs.writeFileSync(list, lines.join('\n'))
  return list
}

/**
 * Junta os textos de uma trilha (que não se sobrepõem) para virarem uma só entrada do FFmpeg.
 * Devolve a lista de unidades de composição: { clips } — um clipe, ou vários textos.
 */
function groupTextLayers(visual, canGroup) {
  const units = []
  const open = new Map() // trilha → grupo de textos aberto
  visual.forEach((clip) => {
    if (!clip.text || !canGroup(clip)) {
      units.push({ clips: [clip] })
      return
    }
    const group = open.get(clip.trackId)
    const last = group && group.clips[group.clips.length - 1]
    if (last && clip.start >= last.start + last.duration - 1e-6) group.clips.push(clip)
    else {
      const unit = { clips: [clip] }
      open.set(clip.trackId, unit)
      units.push(unit)
    }
  })
  return units
}

/**
 * Prepara a exportação: grava PNGs de texto e IRs de reverb, renderiza as trilhas com
 * afinação (via `runFfmpeg`) e devolve os argumentos do comando final.
 */
async function prepareExport(payload, outPath, { workDir, runFfmpeg }) {
  const { project, textImages = {}, colorMatrices = {}, textSequences = {} } = payload
  const opts = { format: 'mp4', codec: 'h264', resolution: 0, fps: 0, quality: 'high', normalize: false, ...payload.options }
  const audioOnly = opts.format === 'mp3' || opts.format === 'wav'
  const W = safeDim(project.width, 1920)
  const H = safeDim(project.height, 1080)
  const fps = safeFps(project.fps)
  const trackById = new Map(project.tracks.map((t) => [t.id, t]))
  const trackOrder = new Map(project.tracks.map((t, i) => [t.id, i]))
  const clips = project.clips.filter((c) => trackById.has(c.trackId) && c.duration > 0 && (c.text || project.media[c.mediaId]))
  const total = clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0)
  if (total <= 0) throw new Error('A timeline está vazia')
  fs.mkdirSync(workDir, { recursive: true })

  let inputs = new Inputs()
  let filters = audioOnly ? [] : [`color=c=black:s=${W}x${H}:r=${fps}:d=${n(total)},format=rgba[base]`]

  // ---------- Vídeo ----------
  const visual = (audioOnly ? [] : clips)
    .filter((c) => {
      const t = trackById.get(c.trackId)
      return t.kind === 'video' && !t.hidden && (c.text || project.media[c.mediaId].kind !== 'audio')
    })
    .sort((a, b) => trackOrder.get(b.trackId) - trackOrder.get(a.trackId) || a.start - b.start)

  const fadesOf = (clip) => clip.text && (clip.text.animation === 'fade' || clip.text.animation === 'slide')
  const textPng = (clip) => Buffer.from(textImages[clip.id] || '', 'base64')
  const framesOf = (clip) => (textSequences[clip.id] && textSequences[clip.id].length ? textSequences[clip.id] : null)
  const canGroup = (clip) => {
    const seq = framesOf(clip)
    return seq ? seq.every((f) => isFramePng(Buffer.from(f.png, 'base64'), W, H)) : isFramePng(textPng(clip), W, H)
  }

  /** Vários textos de uma trilha numa única entrada: imagens em sequência, com quadros vazios nos intervalos. */
  const textGroupLayer = (clips, index) => (inputs, filters, under) => {
    const dir = path.join(workDir, `textgroup_${index}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'vazio.png'), blankPng(W, H))
    const frames = []
    let cursor = 0
    clips.forEach((clip, c) => {
      if (clip.start - cursor > 1e-4) frames.push({ name: 'vazio.png', duration: clip.start - cursor })
      const seq = framesOf(clip) || [{ png: textImages[clip.id], duration: clip.duration }]
      let left = clip.duration
      seq.forEach((f, k) => {
        const duration = k === seq.length - 1 ? left : Math.min(left, f.duration)
        if (duration <= 1e-4) return
        const name = `${c}_${k}.png`
        fs.writeFileSync(path.join(dir, name), Buffer.from(f.png, 'base64'))
        frames.push({ name, duration })
        left -= duration
      })
      cursor = clip.start + clip.duration
    })
    frames.push({ name: 'vazio.png', duration: 1 / fps })
    const i = inputs.add('-f', 'concat', '-safe', '0', '-i', writeImageList(dir, frames))
    const chain = [`[${i}:v]fps=${fps}`, 'format=rgba', `scale=${W}:${H}`]
    const slides = []
    for (const clip of clips) {
      if (framesOf(clip) || !fadesOf(clip)) continue
      const start = clip.start
      const end = clip.start + clip.duration
      const d = Math.min(TEXT_ANIM, clip.duration / 2)
      const during = (a, b) => `enable='gte(t,${n(a)})*lt(t,${n(b)})'`
      chain.push(`fade=t=in:st=${n(start)}:d=${n(d)}:alpha=1:${during(start, start + d)}`, `fade=t=out:st=${n(end - d)}:d=${n(d)}:alpha=1:${during(end - d, end)}`)
      if (clip.text.animation === 'slide') slides.push(`gte(t,${n(start)})*lt(t,${n(start + TEXT_ANIM)})*(1-(t-${n(start)})/${TEXT_ANIM})*${n(SLIDE_DISTANCE * H)}`)
    }
    const from = clips[0].start
    const last = clips[clips.length - 1]
    filters.push(chain.join(',') + `[v${i}]`)
    filters.push(`[${under}][v${i}]overlay=x=0:y='${slides.join('+') || '0'}':eof_action=pass:enable='between(t,${n(from)},${n(last.start + last.duration)})'[o${i}]`)
    return `o${i}`
  }

  const clipLayer = (clip) => (inputs, filters, under) => {
    const start = clip.start
    const end = clip.start + clip.duration
    const chain = []
    let i
    let yExpr = '0'
    const seq = clip.text && textSequences[clip.id]
    if (seq && seq.length) {
      // Animação renderizada quadro a quadro na interface: imagens com duração (concat demuxer).
      const dir = path.join(workDir, `text_${safeId(clip.id)}`)
      fs.mkdirSync(dir, { recursive: true })
      const frames = seq.map((f, k) => {
        const name = `${String(k).padStart(5, '0')}.png`
        fs.writeFileSync(path.join(dir, name), Buffer.from(f.png, 'base64'))
        return { name, duration: f.duration }
      })
      const list = writeImageList(dir, frames)
      i = inputs.add('-f', 'concat', '-safe', '0', '-i', list)
      chain.push(`[${i}:v]fps=${fps}`, 'format=rgba', `scale=${W}:${H}`, `trim=duration=${n(clip.duration)}`, `setpts=PTS-STARTPTS+${n(start)}/TB`)
    } else if (clip.text) {
      const png = path.join(workDir, `text_${safeId(clip.id)}.png`)
      fs.writeFileSync(png, Buffer.from(textImages[clip.id] || '', 'base64'))
      i = inputs.add('-loop', '1', '-framerate', String(fps), '-t', n(clip.duration), '-i', png)
      chain.push(`[${i}:v]format=rgba`, `scale=${W}:${H}`)
      chain.push(`setpts=PTS-STARTPTS+${n(start)}/TB`)
      if (clip.text.animation === 'fade' || clip.text.animation === 'slide') {
        const d = Math.min(TEXT_ANIM, clip.duration / 2)
        chain.push(`fade=t=in:st=${n(start)}:d=${n(d)}:alpha=1`, `fade=t=out:st=${n(end - d)}:d=${n(d)}:alpha=1`)
        if (clip.text.animation === 'slide') yExpr = `if(lt(t-${n(start)},${TEXT_ANIM}),(1-(t-${n(start)})/${TEXT_ANIM})*${n(SLIDE_DISTANCE * H)},0)`
      }
    } else {
      const media = project.media[clip.mediaId]
      const speed = clip.speed || 1
      // GIF: a prévia (drawImage) mostra o primeiro quadro; o demuxer de GIF não aceita -loop.
      const gif = media.kind === 'image' && /\.gif$/i.test(media.path)
      if (gif) i = inputs.add('-i', localMediaPath(media))
      else if (media.kind === 'image') i = inputs.add('-loop', '1', '-framerate', String(fps), '-t', n(clip.duration), '-i', localMediaPath(media))
      else i = addClipInput(inputs, clip, media)
      const still = gif ? `trim=end_frame=1,loop=loop=${Math.ceil(clip.duration * fps)}:size=1,setpts=N/(${fps}*TB),` : ''

      // Tempo: velocidade e posição na timeline primeiro, para que `t` dos filtros seguintes seja o da timeline.
      chain.push(`[${i}:v]${still}setpts=(PTS-STARTPTS)/${n(media.kind === 'image' ? 1 : speed)}+${n(start)}/TB`, `fps=${fps}`)

      // Corte e tamanho-base (encaixado no quadro), como em src/anim.ts clipLayout.
      const tr = clip.transform || { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 } }
      const cr = tr.crop
      if (cr.left || cr.right || cr.top || cr.bottom) {
        chain.push(`crop=iw*${n(1 - cr.left - cr.right)}:ih*${n(1 - cr.top - cr.bottom)}:iw*${n(cr.left)}:ih*${n(cr.top)}`)
      }
      const sw = media.width || W
      const sh = media.height || H
      const cw = sw * (1 - cr.left - cr.right)
      const ch = sh * (1 - cr.top - cr.bottom)
      const fit = Math.min(W / cw, H / ch)
      const bw = cw * fit
      const bh = ch * fit
      const kf = clip.keyframes || {}
      const local = `(t-${n(start)})`
      const ti = clip.transitionIn
      const to = clip.transitionOut
      const tIn = ti.type !== 'none' && ti.duration > 0 ? ti : null
      const tOut = to.type !== 'none' && to.duration > 0 ? to : null
      // Transições com movimento (mesmas fórmulas de src/fx.ts): e = 1 − p²(3 − 2p).
      const pIn = tIn ? `clip((t-${n(start)})/${n(tIn.duration)},0,1)` : null
      const pOut = tOut ? `clip((${n(end)}-t)/${n(tOut.duration)},0,1)` : null
      const eIn = pIn ? `(1-(${pIn})*(${pIn})*(3-2*(${pIn})))` : '0'
      const eOut = pOut ? `(1-(${pOut})*(${pOut})*(3-2*(${pOut})))` : '0'
      const transScale = []
      const transDx = []
      const transDy = []
      const transRot = []
      let transMaxScale = 1
      for (const [tt, e, dir] of [[tIn && tIn.type, eIn, 1], [tOut && tOut.type, eOut, -1]]) {
        if (tt === 'zoomIn') (transScale.push(`(1+0.3*${e})`), (transMaxScale *= 1.3))
        else if (tt === 'zoomOut') transScale.push(`(1-0.25*${e})`)
        else if (tt === 'spin') (transScale.push(`(1-0.4*${e})`), transRot.push(`${-120 * dir}*${e}`))
        else if (tt === 'slideLeft') transDx.push(`${dir}*${e}*W`)
        else if (tt === 'slideRight') transDx.push(`${-dir}*${e}*W`)
        else if (tt === 'slideUp') transDy.push(`${dir}*${e}*H`)
        else if (tt === 'slideDown') transDy.push(`${-dir}*${e}*H`)
      }

      const kfScale = animExpr(kf.scale, tr.scale, local)
      const scaleE = [kfScale, ...transScale].join('*')
      const animatedScale = !!(kf.scale && kf.scale.length) || transScale.length > 0
      // Cor e efeitos vêm antes da escala animada: filtros como lutrgb e hflip derrubam o FFmpeg
      // (corrupção de memória) quando o tamanho do quadro muda a cada quadro.
      // Com escala animada, a base fica no maior tamanho usado (sem perder nitidez ao ampliar).
      const maxS = Math.max(tr.scale, ...(kf.scale || []).map((k) => k.v)) * transMaxScale
      const baseS = animatedScale ? Math.max(1, maxS) : tr.scale
      chain.push(`scale=${even(bw * baseS)}:${even(bh * baseS)}`)
      const fx = clip.effects || {}
      chain.push('format=rgba')

      const c = clip.color
      if (c.lut) chain.push(`lut3d=file='${escapeFilterPath(safeLut(c.lut, workDir))}'`)
      if (c.brightness !== 0 || c.contrast !== 1) {
        const e = `clip((val*${n(1 + c.brightness)}-127.5)*${n(c.contrast)}+127.5,0,255)`
        chain.push(`lutrgb=r='${e}':g='${e}':b='${e}'`)
      }
      const m = colorMatrices[clip.id]
      if (m) {
        chain.push(`colorchannelmixer=rr=${n(m[0])}:rg=${n(m[1])}:rb=${n(m[2])}:gr=${n(m[3])}:gg=${n(m[4])}:gb=${n(m[5])}:br=${n(m[6])}:bg=${n(m[7])}:bb=${n(m[8])}`)
      }

      // Efeitos da camada (antes do pad/rotação, quando a imagem ainda é opaca).
      if (fx.blur > 0) chain.push(`gblur=sigma=${n((fx.blur * H) / 1080)}`)
      if (fx.vignette > 0) chain.push(vignetteChain(i, even(bw * baseS), even(bh * baseS), Math.min(1, fx.vignette)))
      // `noise` altera o canal alfa: ele é separado antes e devolvido depois,
      // senão PNG transparente e fundo removido ganham ruído na área vazia.
      if (fx.grain > 0) chain.push(`format=rgba,split[vc${i}][va${i}];[va${i}]alphaextract[al${i}];[vc${i}]noise=alls=${Math.round(fx.grain * 40)}:allf=t+u,format=rgba[fx${i}];[fx${i}][al${i}]alphamerge`)
      if (fx.blur > 0 || fx.vignette > 0 || fx.grain > 0) chain.push('format=rgba')
      if (animatedScale) chain.push(`scale=w='max(2,trunc(${n(bw)}*(${scaleE})/2)*2)':h='max(2,trunc(${n(bh)}*(${scaleE})/2)*2)':eval=frame`)

      // Com escala animada, a camada muda de tamanho a cada quadro: ela é centralizada numa tela
      // transparente fixa (no maior tamanho), recriada a cada quadro, para não deixar rastro.
      if (animatedScale) {
        filters.push(chain.join(',') + `[s${i}]`)
        filters.push(`color=c=black@0:s=${even(bw * maxS) + 2}x${even(bh * maxS) + 2}:r=${fps}:d=${n(clip.duration)},format=rgba,setpts=PTS-STARTPTS+${n(start)}/TB[cv${i}]`)
        chain.length = 0
        chain.push(`[cv${i}][s${i}]overlay=x='(W-w)/2':y='(H-h)/2':eval=frame:eof_action=pass:format=auto`)
      }
      // Espelho só depois do tamanho fixo: o hflip do FFmpeg cai se o quadro muda de tamanho.
      if (fx.mirror) chain.push('hflip')

      // Opacidade e cor das transições (lineares, como em src/fx.ts).
      const fadeKind = (type) => (type === 'black' ? ':color=black' : type === 'flash' ? ':color=white' : ['dissolve', 'zoomIn', 'zoomOut', 'spin'].includes(type) ? ':alpha=1' : null)
      if (tIn && fadeKind(tIn.type)) chain.push(`fade=t=in:st=${n(start)}:d=${n(tIn.duration)}${fadeKind(tIn.type)}`)
      if (tOut && fadeKind(tOut.type)) chain.push(`fade=t=out:st=${n(end - tOut.duration)}:d=${n(tOut.duration)}${fadeKind(tOut.type)}`)

      // Opacidade: fixa via canal alfa; animada via geq (mais lento, usado só quando necessário).
      if (kf.opacity && kf.opacity.length) {
        chain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${animExpr(kf.opacity, tr.opacity, `(T-${n(start)})`)},0,1)'`)
      } else if (tr.opacity < 1) {
        chain.push(`colorchannelmixer=aa=${n(Math.max(0, tr.opacity))}`)
      }

      const rotAnimated = !!(kf.rotation && kf.rotation.length) || transRot.length > 0
      if (rotAnimated || Math.abs(tr.rotation) > 0.01) {
        const rot = [animExpr(kf.rotation, tr.rotation, local), ...transRot].join('+')
        chain.push(`rotate=a='(${rot})*PI/180':ow='hypot(iw,ih)':oh=ow:c=black@0`)
      }

      const xE = animExpr(kf.x, tr.x, local)
      const yE = animExpr(kf.y, tr.y, local)
      // Deslocamentos extras: transições de deslizar e tremor de câmera (fórmula de src/fx.ts shakeOffset).
      const dx = [...transDx]
      const dy = [...transDy]
      if (fx.shake > 0) {
        dx.push(`${n(fx.shake * 0.012)}*W*(sin(${local}*29.1)+0.6*sin(${local}*47.7+1.3))`)
        dy.push(`${n(fx.shake * 0.012)}*H*(sin(${local}*33.7+0.7)+0.6*sin(${local}*53.1+2.1))`)
      }
      const xOff = dx.length ? `+${dx.join('+')}` : ''
      const yOff = dy.length ? `+${dy.join('+')}` : ''
      filters.push(chain.join(',') + `[v${i}]`)
      filters.push(`[${under}][v${i}]overlay=x='(W-w)/2+(${xE})*W${xOff}':y='(H-h)/2+(${yE})*H${yOff}':eval=frame:eof_action=pass:enable='between(t,${n(start)},${n(end)})'[o${i}]`)
      return `o${i}`
    }
    filters.push(chain.join(',') + `[v${i}]`)
    filters.push(`[${under}][v${i}]overlay=x=0:y='${yExpr}':eof_action=pass:enable='between(t,${n(start)},${n(end)})'[o${i}]`)
    return `o${i}`
  }

  // Composição em camadas. Se as entradas não cabem numa chamada, o que já foi composto vira um vídeo
  // intermediário sem perdas, que serve de base para o lote seguinte.
  let lastVideo = 'base'
  const layers = groupTextLayers(visual, canGroup).map((unit, index) => (unit.clips.length > 1 ? textGroupLayer(unit.clips, index) : clipLayer(unit.clips[0])))
  let pass = 0
  let previous = null
  for (const layer of layers) {
    const mark = { args: inputs.args.length, count: inputs.count, filters: filters.length, last: lastVideo }
    lastVideo = layer(inputs, filters, lastVideo)
    if (inputs.count - (previous ? 1 : 0) <= 1 || !overLimit(inputs.count, inputs.args, MAX_VIDEO_INPUT_CHARS)) continue
    inputs.args.length = mark.args
    inputs.count = mark.count
    filters.length = mark.filters
    const file = path.join(workDir, `layers_${pass}.mkv`)
    const graph = [...filters, `[${mark.last}]format=yuv420p[vpass]`]
    await runFfmpeg(['-y', '-hide_banner', ...inputs.args, ...filterArgs(graph, workDir, `pass${pass}`), '-map', '[vpass]', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-r', String(fps), '-t', n(total), file])
    if (previous) fs.rmSync(previous, { force: true })
    previous = file
    pass++
    inputs = new Inputs()
    const base = inputs.add('-i', file)
    filters = [`[${base}:v]setpts=PTS-STARTPTS,format=yuv420p[base]`]
    lastVideo = layer(inputs, filters, 'base')
  }
  if (!audioOnly) {
    // Resolução de saída: o lado menor vira `resolution` (mantendo a proporção).
    const shortSide = Math.min(W, H)
    const resolution = safeResolution(opts.resolution)
    const target = resolution && resolution !== shortSide ? resolution : 0
    const scale = target ? (W <= H ? `,scale=${target}:-2:flags=lanczos` : `,scale=-2:${target}:flags=lanczos`) : ''
    filters.push(`[${lastVideo}]format=yuv420p${scale}[vout]`)
  }

  // ---------- Áudio ----------
  const audible = (track) => !track.muted && track.volume > 0 && audioClipsOf(project, track.id).length > 0
  // Muitos clipes: cada trilha é pré-mixada em arquivo e entra na chamada final como uma entrada só.
  const audibleClips = project.tracks.filter(audible).flatMap((t) => audioClipsOf(project, t.id))
  const useStems = overLimit(audibleClips.length, audibleClips.flatMap((c) => clipInputArgs(c, project.media[c.mediaId])), MAX_AUDIO_INPUT_CHARS)
  const rawArgs = (file) => ['-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', file]
  const padded = (label, out) => `[${label}]apad=whole_dur=${n(total)},atrim=0:${n(total)}[${out}]`
  const renderRaw = (stemInputs, stemFilters, label, name) => {
    const raw = path.join(workDir, `${name}.raw`)
    stemFilters.push(padded(label, 'stemout'))
    return runFfmpeg(['-y', '-hide_banner', ...stemInputs.args, ...filterArgs(stemFilters, workDir, `${name}_graph`), '-map', '[stemout]', '-f', 'f32le', '-ar', String(SR), '-ac', '2', raw]).then(() => raw)
  }

  /** Trilha seca (clipes mixados, sem efeitos), do tamanho da timeline, em PCM f32le estéreo. */
  const stems = new Map()
  const renderStem = async (track) => {
    if (stems.has(track.id)) return stems.get(track.id)
    const tid = `t${trackOrder.get(track.id)}`
    const batches = splitBatches(audioClipsOf(project, track.id), (c) => clipInputArgs(c, project.media[c.mediaId]))
    const parts = []
    for (const [k, batch] of batches.entries()) {
      const stemInputs = new Inputs()
      const stemFilters = []
      mixClips(project, stemInputs, stemFilters, batch, 'stem')
      parts.push(await renderRaw(stemInputs, stemFilters, 'stem', batches.length > 1 ? `${tid}_dry_${k}` : `${tid}_dry`))
    }
    let raw = parts[0]
    if (parts.length > 1) {
      const stemInputs = new Inputs()
      const stemFilters = []
      mixLabels(stemFilters, parts.map((p) => `[${stemInputs.add(...rawArgs(p))}:a]`), 'stem')
      raw = await renderRaw(stemInputs, stemFilters, 'stem', `${tid}_dry`)
    }
    stems.set(track.id, raw)
    return raw
  }

  const tuned = new Map()
  const renderTuned = async (track) => {
    if (tuned.has(track.id)) return tuned.get(track.id)
    const rawOut = path.join(workDir, `t${trackOrder.get(track.id)}_tuned.raw`)
    await runDsp('processPitch', await renderStem(track), rawOut, track.fx) // em outra thread: a janela não congela
    tuned.set(track.id, rawOut)
    return rawOut
  }

  /**
   * Cadeia completa de uma trilha, como na prévia:
   * [afinação] → EQ → compressor → pan → (seco + reverb) → ducking → volume.
   * `visiting` evita laço quando duas trilhas abaixam uma à outra.
   */
  const trackGraph = async (track, inputs, filters, visiting) => {
    const fx = track.fx
    const tid = `t${trackOrder.get(track.id)}`
    if (fx.autotune.enabled || fx.transpose !== 0) {
      const i = inputs.add(...rawArgs(await renderTuned(track)))
      filters.push(`[${i}:a]anull[${tid}dry]`)
    } else if (useStems) {
      const i = inputs.add(...rawArgs(await renderStem(track)))
      filters.push(`[${i}:a]anull[${tid}dry]`)
    } else {
      mixClips(project, inputs, filters, audioClipsOf(project, track.id), `${tid}dry`)
    }

    let label = `${tid}dry`
    const fxParts = trackFxChain(fx)
    if (fxParts.length) {
      filters.push(`[${label}]${fxParts.join(',')}[${tid}fx]`)
      label = `${tid}fx`
    }
    if (fx.reverb.mix > 0) {
      const ir = path.join(workDir, `${tid}_ir.wav`)
      writeWavFloat(ir, makeReverbIR(SR, fx.reverb.decay))
      const irIn = inputs.add('-i', ir)
      filters.push(`[${label}]asplit[${tid}d][${tid}w]`)
      filters.push(`[${tid}w][${irIn}:a]afir=gtype=-1,volume=${n(fx.reverb.mix)}[${tid}wet]`)
      filters.push(`[${tid}d][${tid}wet]amix=inputs=2:normalize=0:duration=first[${tid}rv]`)
      label = `${tid}rv`
    }
    // Ducking: como na prévia, a voz é medida depois de efeitos, volume e mudo (voz muda não abaixa nada).
    const duck = fx.duck
    const source = duck && duck.enabled && duck.source ? trackById.get(duck.source) : null
    if (source && source.id !== track.id && !visiting.has(source.id) && audible(source)) {
      const key = `${tid}_duck${visiting.size}`
      const voice = new Inputs()
      const voiceFilters = []
      const out = await trackGraph(source, voice, voiceFilters, new Set([...visiting, track.id]))
      const voiceRaw = await renderRaw(voice, voiceFilters, out, `${key}_voz`)
      const gainFile = path.join(workDir, `${key}.raw`)
      await runDsp('writeDuckCurve', voiceRaw, gainFile, duck.depth)
      const gi = inputs.add(...rawArgs(gainFile))
      filters.push(`[${label}][${gi}:a]amultiply[${tid}dk]`)
      label = `${tid}dk`
    }
    filters.push(`[${label}]volume=${n(track.volume)}[${tid}out]`)
    return `${tid}out`
  }

  const trackOuts = []
  for (const track of project.tracks) {
    if (audible(track)) trackOuts.push(`[${await trackGraph(track, inputs, filters, new Set())}]`)
  }

  const master = opts.normalize ? 'mix' : 'aout'
  if (trackOuts.length > 1) filters.push(`${trackOuts.join('')}amix=inputs=${trackOuts.length}:normalize=0:duration=longest[${master}]`)
  else if (trackOuts.length === 1) filters.push(`${trackOuts[0]}anull[${master}]`)
  else filters.push(`anullsrc=r=${SR}:cl=stereo,atrim=0:${n(total)}[${master}]`)
  // Loudness padrão das plataformas de streaming (−14 LUFS, pico −1 dBTP).
  if (opts.normalize) filters.push(`[mix]loudnorm=I=-14:TP=-1:LRA=11,aresample=${SR}[aout]`)

  const crf = { max: 15, high: 19, medium: 23, small: 28 }[opts.quality] ?? 19
  const outFps = String(safeFps(opts.fps || fps))
  const args = ['-y', '-hide_banner', ...inputs.args, ...filterArgs(filters, workDir, 'main')]
  if (audioOnly) {
    args.push('-map', '[aout]')
    if (opts.format === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '320k')
    else args.push('-c:a', 'pcm_s24le')
  } else {
    args.push('-map', '[vout]', '-map', '[aout]', '-r', outFps)
    if (opts.format === 'webm') {
      args.push('-c:v', 'libvpx-vp9', '-crf', String(crf + 12), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-c:a', 'libopus', '-b:a', '192k')
    } else {
      const preset = opts.quality === 'max' ? 'slow' : opts.quality === 'small' ? 'faster' : 'medium'
      if (opts.codec === 'h265') args.push('-c:v', 'libx265', '-preset', preset, '-crf', String(crf + 4), '-tag:v', 'hvc1')
      else args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf))
      args.push('-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', opts.quality === 'small' ? '128k' : '256k', '-movflags', '+faststart')
    }
  }
  args.push('-t', n(total), outPath)
  return { args, total }
}

/**
 * Mixagem simples (sem efeitos) da timeline inteira, para transcrição. Com muitos clipes o grafo vai
 * para um arquivo em `workDir` e as mídias são lidas dentro dele (a linha de comando fica curta).
 */
function buildMixdownArgs(project, sampleRate, workDir) {
  const clips = project.tracks.filter((t) => !t.muted).flatMap((t) => audioClipsOf(project, t.id))
  if (!clips.length) throw new Error('Não há áudio na timeline para transcrever')
  let inputs = new Inputs()
  const filters = []
  if (overLimit(clips.length, clips.flatMap((c) => clipInputArgs(c, project.media[c.mediaId])), MAX_MIXDOWN_INPUT_CHARS)) {
    if (!workDir) throw new Error('Pasta de trabalho necessária para mixar tantos clipes')
    mixClipsInGraph(project, filters, clips, sampleRate, 'mix')
  } else mixClips(project, inputs, filters, clips, 'mix')
  return ['-hide_banner', '-loglevel', 'error', ...inputs.args, ...filterArgs(filters, workDir, 'mixdown'), '-map', '[mix]', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1']
}

module.exports = { prepareExport, buildMixdownArgs, atempoChain, filterArgs }
