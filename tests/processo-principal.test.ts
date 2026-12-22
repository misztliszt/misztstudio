import { afterAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const load = (m: string) => require(`../electron/${m}.cjs`)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miszt-main-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('Range do media://', () => {
  it('sufixo devolve os últimos bytes', () => {
    const { parseRange } = load('media-info')
    expect(parseRange('bytes=-500', 2000)).toEqual({ start: 1500, end: 1999 })
    expect(parseRange('bytes=-5000', 2000)).toEqual({ start: 0, end: 1999 })
    expect(parseRange('bytes=100-', 2000)).toEqual({ start: 100, end: 1999 })
    expect(parseRange('bytes=0-9999', 2000)).toEqual({ start: 0, end: 1999 })
    expect(parseRange('bytes=-0', 2000)).toBe('invalid')
    expect(parseRange('bytes=2000-', 2000)).toBe('invalid')
    expect(parseRange('bytes=-', 2000)).toBeNull()
    expect(parseRange(null, 2000)).toBeNull()
  })
})

describe('rotação do vídeo', () => {
  it('troca largura e altura em vídeo girado 90° (gerado pelo FFmpeg)', () => {
    const { displaySize } = load('media-info')
    const ffmpeg = require('ffmpeg-static')
    const ffprobe = require('ffprobe-static').path
    const base = path.join(dir, 'base.mp4')
    const rot = path.join(dir, 'rot.mp4')
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=0.2', '-pix_fmt', 'yuv420p', base])
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-display_rotation', '90', '-i', base, '-c', 'copy', rot])
    const probe = (f: string) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', f]).toString()).streams[0]
    expect(displaySize(probe(base))).toEqual({ width: 320, height: 180 })
    expect(displaySize(probe(rot))).toEqual({ width: 180, height: 320 })
  })
  it('entende tags.rotate antigo e 180°', () => {
    const { displaySize } = load('media-info')
    expect(displaySize({ width: 4, height: 2, tags: { rotate: '270' } })).toEqual({ width: 2, height: 4 })
    expect(displaySize({ width: 4, height: 2, side_data_list: [{ rotation: -180 }] })).toEqual({ width: 4, height: 2 })
  })
})

describe('fechar a janela', () => {
  const { confirmClose } = load('closeguard')
  it('recusar a segunda pergunta não deixa a primeira confirmada para depois', () => {
    const asked: string[] = []
    const ask = (k: string) => (asked.push(k), k === 'dirty')
    const state = { dirty: true, recording: false, exporting: true }
    expect(confirmClose(state, ask)).toBe(false)
    expect(confirmClose(state, ask)).toBe(false)
    expect(asked).toEqual(['dirty', 'exporting', 'dirty', 'exporting'])
  })
  it('gravação pede confirmação; sem pendências fecha direto', () => {
    expect(confirmClose({ dirty: false, recording: true, exporting: false }, () => false)).toBe(false)
    expect(confirmClose({ dirty: false, recording: false, exporting: false }, () => false)).toBe(true)
  })
})

describe('gravação de tela no disco', () => {
  it('erro de escrita não derruba o programa; o que já foi gravado fica', async () => {
    const { openSink } = load('screenrec')
    const bad = openSink(path.join(dir, 'nao-existe', 'a.webm'))
    await expect(bad.write(Buffer.from('x'))).rejects.toThrow()
    await bad.close()
    expect(bad.error).toBeTruthy()

    const ok = openSink(path.join(dir, 'ok.webm'))
    await ok.write(Buffer.from('abc'))
    await ok.close()
    expect(ok.error).toBeNull()
    expect(fs.readFileSync(path.join(dir, 'ok.webm'), 'utf8')).toBe('abc')
  })
})

describe('recuperação automática', () => {
  it('só volta a liberar o que já estava liberado', () => {
    const { writeAutosave, readAutosave } = load('autosave')
    const { MediaAllowlist } = load('security')
    const ok = path.join(dir, 'importado.mp4')
    const bad = path.join(dir, 'segredo.mp4')
    const before = new MediaAllowlist()
    before.add(ok)
    const file = path.join(dir, 'autosave.edproj')
    writeAutosave(file, JSON.stringify({ media: { a: { path: ok }, b: { path: bad } } }), before)
    const after = new MediaAllowlist()
    expect(readAutosave(file, after).json).toContain('segredo')
    expect(after.has(ok)).toBe(true)
    expect(after.has(bad)).toBe(false)
    writeAutosave(file, null, before)
    expect(readAutosave(file, after)).toBeNull()
  })
})

describe('chave de cache por arquivo', () => {
  it('muda com o conteúdo, a data e os parâmetros', () => {
    const { fileCacheKey } = load('fsutil')
    const f = path.join(dir, 'k.bin')
    fs.writeFileSync(f, 'a')
    const a = fileCacheKey(f, 1, true)
    expect(fileCacheKey(f, 1, true)).toBe(a)
    expect(fileCacheKey(f, 1, false)).not.toBe(a)
    fs.writeFileSync(f, 'maior')
    expect(fileCacheKey(f, 1, true)).not.toBe(a)
  })
})

describe('executáveis do sistema', () => {
  it('só procura em pastas absolutas do PATH, nunca na pasta atual', () => {
    const { findOnPath, systemBin } = load('syspath')
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'ferramenta.exe'), '')
    expect(findOnPath('ferramenta', { PATH: ['.', '', 'relativa', bin].join(path.delimiter) })).toBe(path.join(bin, 'ferramenta.exe'))
    const cwd = process.cwd()
    process.chdir(bin)
    try {
      expect(findOnPath('ferramenta', { PATH: ['.', ''].join(path.delimiter) })).toBeNull()
    } finally {
      process.chdir(cwd)
    }
    if (process.platform === 'win32') expect(path.isAbsolute(systemBin('taskkill.exe'))).toBe(true)
  })
})

describe('yt-dlp', () => {
  it('ignora arquivos de configuração em toda chamada', () => {
    const { ytdlpArgs } = load('downloader')
    expect(ytdlpArgs(['-U'])).toEqual(['--ignore-config', '-U'])
  })
})

describe('biblioteca CC: redirecionamentos', () => {
  const { fetchPublic } = load('library')
  const redirect = (to: string) => ({ status: 302, headers: new Headers({ location: to }) })
  it('valida cada salto', async () => {
    const seen: string[] = []
    const fake = async (url: string, opts: { redirect: string }) => {
      seen.push(url)
      expect(opts.redirect).toBe('manual')
      return url.endsWith('/a') ? redirect('https://cdn.example.org/b') : { status: 200, ok: true, headers: new Headers() }
    }
    await expect(fetchPublic('https://example.org/a', {}, fake)).resolves.toMatchObject({ status: 200 })
    expect(seen).toHaveLength(2)
    await expect(fetchPublic('https://example.org/a', {}, async () => redirect('http://127.0.0.1/x'))).rejects.toThrow(/não permitido/)
    await expect(fetchPublic('https://example.org/a', {}, async () => redirect('/a'))).rejects.toThrow(/redirecionamentos/)
  })
})

describe('valores vindos da interface', () => {
  it('separação de faixas recusa caminho, tempo e modelo inválidos', async () => {
    const { StemEngine } = load('stems')
    const s = new StemEngine(dir, 'ffmpeg')
    const ok = { filePath: path.join(dir, 'a.wav'), inPoint: 0, duration: 1, model: 'htdemucs', twoStems: false }
    for (const bad of [{ filePath: '\\\\srv\\x\\a.wav' }, { filePath: 'rel.wav' }, { inPoint: -1 }, { duration: 'x' }, { duration: Infinity }, { model: '../x' }]) {
      await expect(s.separate({ ...ok, ...bad }, () => {})).rejects.toThrow(/inválid/i)
    }
  })
  it('limpeza e VST recusam caminho e tempo inválidos', async () => {
    const { AudioTools } = load('audiotools')
    const t = new AudioTools(dir, 'ffmpeg')
    const plugin = path.join(dir, 'ok.vst3')
    t.known = new Set([plugin.toLowerCase()])
    await expect(t.clean('rel.wav', 0, 1, 'light')).rejects.toThrow(/inválid/i)
    await expect(t.clean(path.join(dir, 'a.wav'), -3, 1, 'light')).rejects.toThrow(/inválid/i)
    await expect(t.apply(path.join(dir, 'a.wav'), 0, NaN, plugin, '')).rejects.toThrow(/inválid/i)
  })
})

describe('estado do VST', () => {
  it('vai por arquivo temporário, não pela linha de comando', async () => {
    const { AudioTools } = load('audiotools')
    const t = new AudioTools(dir, 'ffmpeg')
    const plugin = path.join(dir, 'ok.vst3')
    t.known = new Set([plugin.toLowerCase()])
    const state = 'A'.repeat(100_000)
    let seen: string[] = []
    let content = ''
    t.helper.run = async (_bin: string, args: string[], onLine: (l: string, s: string) => void) => {
      seen = args
      content = fs.readFileSync(args[args.indexOf('--state-file') + 1], 'utf8')
      onLine('{"state":"x"}', 'out')
    }
    await t.editor(plugin, state)
    expect(content).toBe(state)
    expect(seen.join(' ').length).toBeLessThan(2000)
    expect(seen[0]).toBe('-I')
    expect(fs.existsSync(seen[seen.indexOf('--state-file') + 1])).toBe(false)
  })
})
