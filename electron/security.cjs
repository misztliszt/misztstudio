// Regras de segurança do processo principal: o que a interface pode pedir e o que ela pode ler.
// Funções puras (sem Electron) para poderem ser testadas.

const fs = require('node:fs')
const path = require('node:path')

const norm = (p) => {
  const n = path.normalize(String(p))
  return process.platform === 'win32' ? n.toLowerCase() : n
}

/** Caminho de rede ou de dispositivo (\\servidor\…, //servidor/…, \\?\UNC\…, \??\…). */
const isUncPath = (p) => /^[\\/]{2}|^[\\/]\?\?[\\/]/.test(String(p))

/** \\servidor\compartilhamento de um caminho de rede, em minúsculas; null para o que não é um. */
function uncRoot(p) {
  const m = /^[\\/]{2}(?:\?[\\/]UNC[\\/])?([^\\/?.][^\\/]*)[\\/]+([^\\/]+)/i.exec(String(p))
  return m ? `\\\\${m[1]}\\${m[2]}`.toLowerCase() : null
}

/**
 * Compartilhamentos de rede em que o programa pode tocar: acessar um servidor citado por um projeto
 * de terceiros entregaria o hash de rede (NTLM) do usuário. `trust` vale só na sessão; `choose`
 * (pasta ou mídia escolhida pelo próprio usuário) também fica gravado.
 */
const uncTrust = {
  roots: new Set(),
  chosen: new Set(),
  file: null,
  load(file) {
    this.file = file
    this.chosen = new Set()
    try {
      for (const r of JSON.parse(fs.readFileSync(file, 'utf8'))) if (uncRoot(r)) this.chosen.add(uncRoot(r))
    } catch {
      // ainda não há lista
    }
    this.roots = new Set(this.chosen)
  },
  trust(p) {
    const root = typeof p === 'string' ? uncRoot(p) : null
    if (root) this.roots.add(root)
  },
  choose(p) {
    this.trust(p)
    const root = typeof p === 'string' ? uncRoot(p) : null
    if (!root || this.chosen.has(root)) return
    this.chosen.add(root)
    if (!this.file) return
    try {
      fs.writeFileSync(this.file, JSON.stringify([...this.chosen]))
    } catch {
      // a confiança vale pelo menos nesta sessão
    }
  },
}

/** Compartilhamentos citados em `paths` que ainda não são confiáveis (não acessa nada). */
function untrustedShares(paths) {
  const roots = paths.map((p) => (typeof p === 'string' ? uncRoot(p) : null))
  return [...new Set(roots.filter((r) => r && !uncTrust.roots.has(r)))]
}

/** Arquivos de fora que um projeto cita: mídias e LUTs. */
function projectPaths(json) {
  let luts = []
  try {
    luts = JSON.parse(json).clips.map((c) => c && c.lut)
  } catch {
    // sem clipes
  }
  return [...new MediaAllowlist().referenced(json), ...luts.filter((p) => typeof p === 'string')]
}

/** Caminho de arquivo local absoluto (nunca uma URL, nunca algo que comece com "-"). */
function isLocalPath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 4096 || p.includes('\0')) return false
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(p)) return false // http://, file://, concat:// …
  if (/^(concat|subfile|pipe|crypto|data|tcp|udp|rtmp|rtsp):/i.test(p)) return false
  if (isUncPath(p) && !uncTrust.roots.has(uncRoot(p))) return false
  return path.isAbsolute(p)
}

/** Recusa tempos (segundos) que não sejam números finitos e razoáveis. */
function assertTimeRange(inPoint, duration) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e6
  if (!ok(inPoint) || !ok(duration) || duration === 0) throw new Error('Trecho inválido')
}

/** Como `assertTimeRange`, mas sem trecho nenhum vale a faixa inteira (tom no Modo DJ). */
function assertOptionalTimeRange(inPoint, duration) {
  if (inPoint !== undefined || duration !== undefined) assertTimeRange(inPoint, duration)
}

/** Só arquivos que o próprio programa conhece podem ser lidos pelo protocolo media://. */
class MediaAllowlist {
  constructor() {
    this.files = new Set()
  }
  add(p) {
    if (isLocalPath(p)) this.files.add(norm(p))
  }
  has(p) {
    return isLocalPath(p) && this.files.has(norm(p))
  }
  /** Libera as mídias citadas num projeto (caminho, URL media://, miniatura e proxy) ao abri-lo. */
  addFromProject(json) {
    for (const p of this.referenced(json)) this.add(p)
  }
  /** Lança se algum clipe usa uma mídia não liberada (antes de exportar ou mixar). */
  requireProject(project) {
    const clips = project && Array.isArray(project.clips) ? project.clips : []
    for (const c of clips) {
      const m = c && c.mediaId && project.media && project.media[c.mediaId]
      if (m && !this.has(m.path)) throw new Error(`Mídia não liberada: “${String(m.name || m.path).slice(0, 80)}”. Importe o arquivo de novo.`)
    }
  }
  /** Caminhos de mídia citados num projeto. */
  referenced(json) {
    const found = []
    let proj
    try {
      proj = JSON.parse(json)
    } catch {
      return found
    }
    const media = proj && typeof proj === 'object' && proj.media && typeof proj.media === 'object' ? Object.values(proj.media) : []
    for (const m of media) {
      if (!m || typeof m !== 'object') continue
      for (const v of [m.path, m.proxy]) if (typeof v === 'string') found.push(v.startsWith('media://') ? fromMediaUrl(v) : v)
      for (const v of [m.url, m.thumb]) if (typeof v === 'string' && v.startsWith('media://')) found.push(fromMediaUrl(v))
    }
    return found
  }
}

function fromMediaUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1))
  } catch {
    return ''
  }
}

/** Origens da própria interface (a empacotada e, só em desenvolvimento, o servidor do Vite). */
function isTrustedUrl(url, isDev) {
  if (typeof url !== 'string') return false
  if (url.startsWith('app://bundle/')) return true
  return !!isDev && url.startsWith('http://localhost:5173/')
}

/** Valor do cabeçalho CORS do media://: só as origens da própria interface. */
function corsOrigin(origin, isDev) {
  if (origin === 'app://bundle') return origin
  if (isDev && origin === 'http://localhost:5173') return origin
  return null
}

const SETTING_KEYS = {
  downloadDir: 'dir',
  recordDir: 'dir',
  exportDir: 'dir',
  lastExportDir: 'dir',
  autosaveSeconds: 'seconds',
  previewQuality: ['full', 'half', 'quarter'],
  proxyMode: ['auto', 'always', 'never'],
  checkUpdates: 'bool',
  shortcuts: 'map',
}

/**
 * Confere um pedaço de preferências vindo da interface. Devolve só chaves conhecidas, já validadas;
 * `isDir` diz se uma pasta existe. Lança Error se algum valor for inválido.
 */
function sanitizeSettingsPatch(patch, isDir) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Preferências inválidas')
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    const rule = SETTING_KEYS[key]
    if (!rule) continue // chaves desconhecidas são ignoradas
    if (rule === 'dir') {
      if (value === null || value === '') out[key] = null
      else if (isLocalPath(value) && isDir(value)) out[key] = value
      else throw new Error('A pasta escolhida não existe')
    } else if (rule === 'seconds') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 5 || value > 3600) throw new Error('Intervalo de salvamento inválido')
      out[key] = Math.round(value)
    } else if (rule === 'bool') out[key] = value === true
    else if (rule === 'map') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Atalhos inválidos')
      const clean = {}
      for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && v.length <= 64 && /^[\w.-]{1,64}$/.test(k)) clean[k] = v
      out[key] = clean
    } else if (Array.isArray(rule)) {
      if (!rule.includes(value)) throw new Error(`Valor inválido para ${key}`)
      out[key] = value
    }
  }
  return out
}

const hasProjectExt = (p) => typeof p === 'string' && path.extname(p).toLowerCase() === '.edproj'

module.exports = { isLocalPath, MediaAllowlist, isTrustedUrl, corsOrigin, sanitizeSettingsPatch, hasProjectExt, norm, isUncPath, uncTrust, untrustedShares, projectPaths, assertTimeRange, assertOptionalTimeRange }
