// Carrega o main.cjs de verdade com um `electron` falso e chama os handlers como a interface faria.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const Module = require('node:module')
const cjsFs = require('node:fs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miszt-ipc-'))
const userData = path.join(dir, 'userData')
const cwd = process.cwd()

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const asked: { detail: string }[] = []
let answer = 1
let saveDialogs = 0
let openResult: string[] = []

const PATHS: Record<string, string> = { userData, videos: '\\\\redir\\videos\\eu', documents: '\\\\redir2\\docs\\eu', music: dir }
const noop = () => {}
class FakeWindow {
  static getAllWindows = () => [new FakeWindow()]
  webContents = { on: noop, setWindowOpenHandler: noop, send: noop, isDestroyed: () => false }
  on = noop
  loadURL = noop
  isDestroyed = () => false
  isMinimized = () => false
  focus = noop
}
const electron = {
  app: { isPackaged: false, getPath: (n: string) => PATHS[n], getVersion: () => '0.0.0', requestSingleInstanceLock: () => true, on: noop, quit: noop, whenReady: () => Promise.resolve() },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  dialog: {
    showMessageBox: async (_w: unknown, o: { detail: string }) => (asked.push(o), { response: answer }),
    showMessageBoxSync: () => 0,
    showSaveDialog: async () => (saveDialogs++, { canceled: false, filePath: path.join(dir, saveDialogs + '.edproj') }),
    showOpenDialog: async () => ({ canceled: false, filePaths: openResult }),
  },
  protocol: { registerSchemesAsPrivileged: noop, handle: noop },
  shell: {},
  session: { defaultSession: { setPermissionRequestHandler: noop, setPermissionCheckHandler: noop, setDisplayMediaRequestHandler: noop } },
  desktopCapturer: {},
  globalShortcut: {},
}

const call = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({ senderFrame: { url: 'app://bundle/index.html' } }, ...args) as Promise<any>

// Caminhos \\nas… e \\redir… "existem" sem tocar a rede; cada consulta fica anotada.
const touched: string[] = []
const realExists = cjsFs.existsSync
const launch = path.join(dir, 'inicial.edproj')
const legit = path.join(dir, 'legitimo.mp4')
const secret = path.join(dir, 'segredo.mp4')
const proj = (...paths: string[]) => JSON.stringify({ media: Object.fromEntries(paths.map((p, i) => [`m${i}`, { id: `m${i}`, path: p, name: `n${i}` }])), tracks: [{ id: 't', kind: 'video' }], clips: paths.map((_, i) => ({ id: `c${i}`, trackId: 't', mediaId: `m${i}`, start: 0, in: 0, duration: 1 })) })
let security: any
const load = Module._load

beforeAll(async () => {
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(launch, proj(legit))
  process.argv.push(launch)
  cjsFs.existsSync = (p: string) => {
    if (/^[\\/]{2}(nas|redir)/i.test(String(p))) return (touched.push(String(p)), true)
    return realExists(p)
  }
  Module._load = function (request: string, ...rest: unknown[]) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  }
  require('../electron/main.cjs')
  security = require('../electron/security.cjs')
  await new Promise((r) => setTimeout(r, 20))
})
afterAll(() => {
  Module._load = load
  cjsFs.existsSync = realExists
  process.argv.splice(process.argv.indexOf(launch), 1)
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('projeto inicial regravado pela interface', () => {
  it('não libera arquivos novos na segunda leitura', async () => {
    await call('project:initial')
    expect(await call('media:exists', [legit])).toEqual([false])
    await call('project:save', { json: proj(legit, secret), filePath: launch })
    await call('project:initial')
    await expect(call('media:frame', secret, 0)).rejects.toThrow(/não liberado/)
    await expect(call('media:proxy', secret)).rejects.toThrow(/não liberado/)
  })
})

describe('exportação e mixagem', () => {
  it('recusam mídia não liberada antes de qualquer diálogo ou argumento', async () => {
    const project = JSON.parse(proj(legit, secret))
    const before = saveDialogs
    await expect(call('export:start', { project, options: { format: 'mp4' } })).rejects.toThrow(/não liberada/)
    await expect(call('audio:mixdown', project, 16000)).rejects.toThrow(/não liberada/)
    expect(saveDialogs).toBe(before)
  })
})

describe('pastas do sistema redirecionadas para a rede', () => {
  it('userData, vídeos e documentos valem sem pergunta e sem ir para o arquivo', () => {
    expect(security.isLocalPath('\\\\redir\\videos\\eu\\a.mp4')).toBe(true)
    expect(security.isLocalPath('\\\\redir2\\docs\\eu\\a.mp4')).toBe(true)
  })
})

describe('mídia de rede num projeto', () => {
  const nas = '\\\\nas\\filmes\\a.mp4'
  const persisted = () => (realExists(path.join(userData, 'unc-confiaveis.json')) ? JSON.parse(fs.readFileSync(path.join(userData, 'unc-confiaveis.json'), 'utf8')) : [])
  const openViaDialog = async (json: string) => {
    const file = path.join(dir, `rede${Math.random()}.edproj`)
    fs.writeFileSync(file, json)
    openResult = [file]
    return call('project:open')
  }

  it('recusado no diálogo: nada é acessado nem liberado', async () => {
    answer = 0
    asked.length = 0
    await openViaDialog(proj(nas))
    expect(asked).toHaveLength(1)
    expect(asked[0].detail).toContain('\\\\nas\\filmes')
    expect(await call('media:exists', [nas])).toEqual([false])
    expect(touched.filter((p) => p.includes('nas'))).toEqual([])
    expect(persisted()).toEqual([])
  })

  it('aceito: confia, libera e a interface reconfere; fica lembrado', async () => {
    answer = 1
    asked.length = 0
    await openViaDialog(proj(nas, legit))
    expect(asked).toHaveLength(1)
    expect(await call('media:exists', [nas])).toEqual([true])
    expect(persisted()).toEqual(['\\\\nas\\filmes'])
    await openViaDialog(proj(nas))
    expect(asked).toHaveLength(1)
  })

  it('biblioteca de DJ com faixas na rede pergunta e marca como existentes', async () => {
    answer = 1
    asked.length = 0
    const xml = path.join(dir, 'dj.xml')
    fs.writeFileSync(xml, '<DJ_PLAYLISTS><COLLECTION><TRACK TrackID="1" Name="x" Location="file://localhost//nas-dj/musicas/a.mp3"/></COLLECTION></DJ_PLAYLISTS>')
    openResult = [xml]
    const lib = await call('dj:load', 'rekordbox', null)
    expect(asked).toHaveLength(1)
    expect(asked[0].detail).toContain('\\\\nas-dj\\musicas')
    expect(lib.tracks[0].exists).toBe(true)
  })
})
