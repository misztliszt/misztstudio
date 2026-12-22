const { app, BrowserWindow, ipcMain, dialog, protocol, shell, session, desktopCapturer, globalShortcut } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { spawn, track, killAll, runTask, cancelTask, defaultCwd } = require('./procs.cjs')
const { Readable } = require('node:stream')
const { prepareExport, buildMixdownArgs } = require('./export.cjs')
const { StemEngine } = require('./stems.cjs')
const { Downloader } = require('./downloader.cjs')
const { AudioTools } = require('./audiotools.cjs')
const { ExportQueue } = require('./exportqueue.cjs')
const { writeFileAtomic, fileCacheKey } = require('./fsutil.cjs')
const { displaySize, parseRange } = require('./media-info.cjs')
const { confirmClose } = require('./closeguard.cjs')
const { openSink } = require('./screenrec.cjs')
const { writeAutosave, readAutosave, autosavePaths } = require('./autosave.cjs')
const { cleanupCaches } = require('./cleanup.cjs')
const { isLocalPath, MediaAllowlist, isTrustedUrl, corsOrigin, sanitizeSettingsPatch, hasProjectExt, norm, uncTrust, untrustedShares, projectPaths, assertTimeRange, assertOptionalTimeRange } = require('./security.cjs')
const { setupUpdater } = require('./updater.cjs')
const { detectKeyFile } = require('./analysis.cjs')
const { Library } = require('./library.cjs')
const { loadLibrary, detectSources } = require('./djlibrary.cjs')

// O modo de desenvolvimento só existe fora do app instalado (senão qualquer atalho com --dev carregaria localhost).
const isDev = !app.isPackaged && process.argv.includes('--dev')

// Só arquivos que o programa conhece (importados, abertos num projeto ou gerados por ele) saem pelo media://.
const mediaAllowed = new MediaAllowlist()
// Projetos que o usuário abriu ou salvou nesta sessão (o renderer só pode gravar por cima deles).
const knownProjects = new Set()
// Projetos gravados nesta sessão: o conteúdo veio da interface, então reabri-los não libera nada novo.
const savedProjects = new Set()
// Arquivos exportados e faixas de bibliotecas de DJ (lidas pelo processo principal).
const exportOutputs = new Set()
const djPaths = new Set()

/** Só dá para processar mídia que já está liberada (senão a interface leria qualquer arquivo pelo resultado). */
function requireMedia(filePath) {
  if (!mediaAllowed.has(filePath)) throw new Error('Caminho de arquivo inválido ou não liberado')
}
/** Mídias e pastas que o próprio usuário escolheu: o compartilhamento de rede delas fica lembrado. */
const choosePaths = (paths) => paths.forEach((p) => uncTrust.choose(p))

/**
 * Se `paths` cita compartilhamentos de rede ainda não confiáveis, pergunta antes de qualquer acesso.
 * Devolve true se o usuário permitiu.
 */
async function confirmShares(paths) {
  const shares = untrustedShares(paths)
  if (!shares.length) return false
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Não acessar', 'Acessar'],
    defaultId: 0,
    cancelId: 0,
    title: 'Arquivos na rede',
    message: 'Há arquivos em pastas de rede. Acessar?',
    detail: `${shares.slice(0, 12).join('\n')}\n\nAo acessar, o Windows envia a sua identificação de rede ao servidor. Aceite apenas se você o conhece.`,
  })
  if (response !== 1) return false
  shares.forEach((s) => uncTrust.choose(s))
  return true
}

/** Abre um .edproj e libera as mídias dele (nada novo se foi a interface que o gravou nesta sessão). */
async function openProjectFile(filePath) {
  const json = fs.readFileSync(filePath, 'utf8')
  knownProjects.add(norm(filePath))
  if (!savedProjects.has(norm(filePath))) {
    await confirmShares(projectPaths(json))
    mediaAllowed.addFromProject(json)
  }
  return { filePath, json }
}
// Só a nossa interface pode chamar o processo principal.
const rawHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, fn) =>
  rawHandle(channel, (e, ...args) => {
    const url = e.senderFrame ? e.senderFrame.url : ''
    if (!isTrustedUrl(url, isDev)) throw new Error('Origem não autorizada')
    return fn(e, ...args)
  })

// ffmpeg-static/ffprobe-static ficam dentro de app.asar.unpacked quando empacotado.
function binPath(p) {
  return p ? p.replace('app.asar', 'app.asar.unpacked') : null
}
const FFMPEG = binPath(require('ffmpeg-static')) || 'ffmpeg'
const FFPROBE = binPath(require('ffprobe-static').path) || 'ffprobe'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.gif': 'image/gif',
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  // A interface empacotada é servida por app:// (e não file://) para que workers e o AudioWorklet carreguem como módulos.
  { scheme: 'app', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
])

const DIST = path.join(__dirname, '..', 'dist')
const APP_MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
}

function handleApp(request) {
  const rel = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, '') || 'index.html'
  const file = path.normalize(path.join(DIST, rel))
  if (!file.startsWith(DIST + path.sep)) return new Response('forbidden', { status: 403 })
  try {
    const data = fs.readFileSync(file)
    return new Response(data, { headers: { 'Content-Type': APP_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } })
  } catch {
    return new Response('not found', { status: 404 })
  }
}

/** Projeto passado na linha de comando (duplo clique num .edproj), sempre com caminho absoluto. */
function projectFromArgs(argv, cwd) {
  const found = argv.slice(1).find((a) => a.toLowerCase().endsWith('.edproj') && fs.existsSync(path.resolve(cwd, a)))
  return found ? path.resolve(cwd, found) : null
}
// Resolvido antes de o programa trocar de pasta.
const launchProject = projectFromArgs(process.argv, process.cwd())

const thumbDir = path.join(os.tmpdir(), 'miszt-studio-thumbs')

// Serve arquivos locais com suporte a Range, necessário para o <video> buscar posições.
function handleMedia(request) {
  let filePath
  try {
    filePath = decodeURIComponent(new URL(request.url).pathname.slice(1))
  } catch {
    return new Response('bad request', { status: 400 })
  }
  if (!mediaAllowed.has(filePath)) return new Response('forbidden', { status: 403 })
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return new Response('not found', { status: 404 })
  }
  const headers = {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
  }
  const origin = corsOrigin(request.headers.get('origin'), isDev)
  if (origin) headers['Access-Control-Allow-Origin'] = origin
  const range = request.headers.get('range')
  const part = parseRange(range, stat.size)
  if (part === 'invalid') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } })
  if (part) {
    const { start, end } = part
    const stream = fs.createReadStream(filePath, { start, end })
    return new Response(Readable.toWeb(stream), {
      status: 206,
      headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${stat.size}` },
    })
  }
  return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(stat.size) },
  })
}

function mediaUrl(filePath) {
  mediaAllowed.add(filePath)
  return 'media://local/' + encodeURIComponent(filePath)
}

function run(bin, args) {
  return new Promise((resolve, reject) => {
    track(
      execFile(bin, args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: defaultCwd(bin) }, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message))
        else resolve(stdout)
      }),
    )
  })
}

async function probe(filePath) {
  if (!isLocalPath(filePath)) throw new Error('Caminho de arquivo inválido')
  const ext = path.extname(filePath).toLowerCase()
  const out = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath])
  const info = JSON.parse(out)
  const streams = info.streams || []
  const video = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic))
  const audio = streams.find((s) => s.codec_type === 'audio')
  const kind = IMAGE_EXT.has(ext) ? 'image' : video ? 'video' : audio ? 'audio' : null
  if (!kind) throw new Error('Formato sem vídeo ou áudio reconhecível')
  const duration = Number(info.format && info.format.duration) || 0

  let thumb = null
  if (kind === 'video' || kind === 'image') {
    fs.mkdirSync(thumbDir, { recursive: true })
    const thumbPath = path.join(thumbDir, crypto.createHash('sha1').update(filePath).digest('hex') + '.jpg')
    const seek = kind === 'video' ? String(Math.min(1, duration / 2)) : '0'
    try {
      await run(FFMPEG, ['-y', '-ss', seek, '-i', filePath, '-frames:v', '1', '-vf', 'scale=240:-2', thumbPath])
      thumb = mediaUrl(thumbPath)
    } catch {
      thumb = null
    }
  }

  return {
    path: filePath,
    url: mediaUrl(filePath),
    name: path.basename(filePath),
    kind,
    duration: kind === 'image' ? 0 : duration,
    ...(video ? displaySize(video) : { width: 0, height: 0 }),
    hasAudio: Boolean(audio),
    thumb,
    codec: video ? video.codec_name : undefined,
    proxy: null,
  }
}

const proxyDir = path.join(os.tmpdir(), 'miszt-studio-proxies')
const proxyJobs = new Map()

/** Gera (ou reaproveita) uma versão 540p leve em H.264 para a prévia. */
function makeProxy(filePath) {
  if (proxyJobs.has(filePath)) return proxyJobs.get(filePath)
  fs.mkdirSync(proxyDir, { recursive: true })
  const stat = fs.statSync(filePath)
  const key = crypto.createHash('sha1').update(`${filePath}|${stat.size}|${stat.mtimeMs}`).digest('hex')
  const out = path.join(proxyDir, key + '.mp4')
  if (fs.existsSync(out)) return Promise.resolve(mediaUrl(out))
  const job = (async () => {
    const info = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', filePath]))
    const total = Number(info.format && info.format.duration) || 0
    const tmp = out + '.part.mp4'
    await new Promise((resolve, reject) => {
      const proc = spawn(
        FFMPEG,
        ['-y', '-hide_banner', '-i', filePath, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:540', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-g', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', tmp],
        { windowsHide: true },
      )
      proc.stderr.on('data', (chunk) => {
        const m = /time=(\d+):(\d+):(\d+\.?\d*)/.exec(chunk.toString())
        if (m && total > 0) {
          const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
          sendUi('proxy:progress', filePath, Math.min(1, t / total))
        }
      })
      proc.on('error', reject)
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Falha ao gerar proxy'))))
    })
    fs.renameSync(tmp, out)
    return mediaUrl(out)
  })()
  proxyJobs.set(filePath, job)
  job.catch(() => {}).finally(() => proxyJobs.delete(filePath))
  return job
}

const autosavePath = () => path.join(app.getPath('userData'), 'autosave.edproj')

// Preferências gerais (ex.: pasta de downloads).
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json')
const DEFAULT_SETTINGS = {
  downloadDir: null,
  recordDir: null,
  exportDir: null,
  autosaveSeconds: 20,
  previewQuality: 'full',
  proxyMode: 'auto',
  checkUpdates: true,
  shortcuts: {},
}
function readSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) || {}) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}
function writeSettings(s) {
  writeFileAtomic(settingsPath(), JSON.stringify(s, null, 2))
}

// Projetos recentes (mais novo primeiro).
const recentPath = () => path.join(app.getPath('userData'), 'recent.json')
function readRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(recentPath(), 'utf8'))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
function writeRecent(list) {
  writeFileAtomic(recentPath(), JSON.stringify(list.slice(0, 12), null, 2))
}
function addRecent(filePath) {
  let summary = {}
  try {
    const p = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    const duration = (p.clips || []).reduce((m, c) => Math.max(m, c.start + c.duration), 0)
    summary = { width: p.width, height: p.height, duration, clips: (p.clips || []).length }
  } catch {
    // resumo é opcional
  }
  writeRecent([{ path: filePath, name: path.basename(filePath, path.extname(filePath)), openedAt: Date.now(), ...summary }, ...readRecent().filter((r) => r.path !== filePath)])
}

let mainWindow
let exportQueue = null
/** Envia à interface só se a janela ainda existe (senão o Electron lança "Object has been destroyed"). */
function sendUi(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(channel, ...args)
}
// O renderer avisa quando o projeto tem alterações não salvas ou uma gravação pendente.
let projectDirty = false
let recordingActive = false

const CLOSE_QUESTIONS = {
  dirty: {
    buttons: ['Voltar ao projeto', 'Sair sem salvar'],
    title: 'Alterações não salvas',
    message: 'O projeto tem alterações que ainda não foram salvas.',
    detail: 'Volte ao projeto e salve com Ctrl+S, ou saia sem salvar (a cópia de recuperação automática fica disponível na próxima abertura).',
  },
  recording: {
    buttons: ['Voltar à gravação', 'Sair e perder a gravação'],
    title: 'Gravação não salva',
    message: 'Há uma gravação em andamento ou ainda não salva.',
    detail: 'Volte, pare e salve a gravação antes de sair.',
  },
  exporting: {
    buttons: ['Continuar exportando', 'Sair e cancelar'],
    title: 'Exportação em andamento',
    message: 'Há exportações em andamento ou na fila.',
    detail: 'Se sair agora, elas serão canceladas.',
  },
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0e0f13',
    title: 'Miszt Studio',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    // Barra de título integrada: a toolbar do app ocupa o topo e o Windows desenha só os botões da janela.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#a9afbd', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // O microfone ao vivo e as exportações continuam com a janela minimizada.
      backgroundThrottling: false,
    },
  })
  // A janela nunca navega para fora da interface do app (nem abre <webview>).
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isTrustedUrl(url, isDev)) e.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (e) => e.preventDefault())
  // Links externos (ex.: textos das licenças Creative Commons) abrem no navegador, nunca dentro do app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/(creativecommons\.org|www\.jamendo\.com|freesound\.org|ccmixter\.org|wikimedia\.org|commons\.wikimedia\.org|openverse\.org)\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Alterações, gravação ou exportações pendentes: pergunta antes de fechar, a cada tentativa.
  mainWindow.on('close', (e) => {
    const exporting = !!(exportQueue && exportQueue.active)
    const ask = (kind) => dialog.showMessageBoxSync(mainWindow, { type: 'warning', defaultId: 0, cancelId: 0, ...CLOSE_QUESTIONS[kind] }) === 1
    if (!confirmClose({ dirty: projectDirty, recording: recordingActive, exporting }, ask)) e.preventDefault()
    else if (exporting) for (const j of exportQueue.list()) exportQueue.cancel(j.id)
  })
  // Interface recarregada ou derrubada: não há mais gravação em andamento.
  mainWindow.webContents.on('did-finish-load', () => (recordingActive = false))
  mainWindow.webContents.on('render-process-gone', () => (recordingActive = false))
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  if (isDev) mainWindow.loadURL('http://localhost:5173')
  else mainWindow.loadURL('app://bundle/index.html')
}

// Uma só instância: dar duplo clique em outro .edproj abre o projeto na janela que já está aberta
// (duas instâncias dividiriam a mesma pasta de dados e se atropelariam).
if (!app.requestSingleInstanceLock()) app.quit()
else {
  // Pasta de trabalho segura (só depois do bloqueio de instância, que guarda a pasta original):
  // nada é procurado nem gravado na pasta de onde o programa foi aberto.
  const userData = app.getPath('userData')
  fs.mkdirSync(userData, { recursive: true })
  process.chdir(userData)
  app.on('second-instance', (_e, argv, workingDirectory) => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    const file = projectFromArgs(argv, workingDirectory)
    if (file) {
      uncTrust.trust(file)
      knownProjects.add(norm(file))
      sendUi('project:external', file)
    }
  })
}

app.whenReady().then(() => {
  // Compartilhamentos de rede já escolhidos, pastas das preferências e pastas do Windows redirecionadas.
  uncTrust.load(path.join(app.getPath('userData'), 'unc-confiaveis.json'))
  const saved = readSettings()
  const systemDirs = ['userData', 'videos', 'documents'].map((name) => app.getPath(name))
  for (const p of [...systemDirs, saved.downloadDir, saved.recordDir, saved.exportDir, saved.lastExportDir, launchProject]) uncTrust.trust(p)
  protocol.handle('media', handleMedia)
  protocol.handle('app', handleApp)

  // Microfone para gravação de narração (só a nossa interface pede).
  const permitted = (url, permission) => isTrustedUrl(url, isDev) && (permission === 'media' || permission === 'clipboard-read')
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(permitted(wc.getURL(), permission)))
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permitted(wc ? wc.getURL() : '', permission))

  ipcMain.handle('recent:list', () =>
    readRecent().map((r) => ({ ...r, exists: fs.existsSync(r.path) })),
  )
  ipcMain.handle('recent:remove', (_e, filePath) => writeRecent(readRecent().filter((r) => r.path !== filePath)))
  ipcMain.handle('project:openPath', async (_e, filePath) => {
    // Só projetos da lista de recentes (ou já abertos nesta sessão), e só arquivos .edproj.
    const known = knownProjects.has(norm(filePath)) || readRecent().some((r) => norm(r.path) === norm(filePath))
    if (!hasProjectExt(filePath) || !known) throw new Error('Este arquivo não é um projeto conhecido')
    uncTrust.trust(filePath)
    const opened = await openProjectFile(filePath)
    addRecent(filePath)
    return opened
  })
  ipcMain.handle('app:setDirty', (_e, dirty) => {
    projectDirty = dirty === true
  })
  ipcMain.handle('app:setRecording', (_e, active) => {
    recordingActive = active === true
  })
  ipcMain.handle('task:cancel', (_e, kind) => {
    if (['clean', 'reverse', 'freeze', 'vst'].includes(kind)) cancelTask(kind)
  })
  // Quais arquivos de mídia ainda existem (para avisar de mídia movida ou apagada ao abrir um projeto).
  ipcMain.handle('media:exists', (_e, paths) => (Array.isArray(paths) ? paths.map((p) => isLocalPath(p) && fs.existsSync(p)) : []))
  ipcMain.handle('shell:show', (_e, filePath) => {
    if (isLocalPath(filePath) && (mediaAllowed.has(filePath) || exportOutputs.has(norm(filePath)))) shell.showItemInFolder(filePath)
  })
  // Só abre o site oficial do VB-CABLE (cabo de áudio virtual usado no microfone ao vivo).
  ipcMain.handle('shell:vbcable', () => shell.openExternal('https://vb-audio.com/Cable/'))
  // Abre a tela de privacidade do microfone do Windows (o usuário decide lá).
  ipcMain.handle('shell:micSettings', () => shell.openExternal(process.platform === 'win32' ? 'ms-settings:privacy-microphone' : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'))

  ipcMain.handle('project:initial', () => (launchProject ? openProjectFile(launchProject) : null))

  ipcMain.handle('media:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar mídia',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Mídia', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
        { name: 'Todos', extensions: ['*'] },
      ],
    })
    if (res.canceled) return []
    choosePaths(res.filePaths)
    return probeMany(res.filePaths)
  })

  // Os caminhos vêm do preload (arquivos arrastados pelo usuário), não de texto da interface.
  ipcMain.handle('media:probe', (_e, paths) => {
    const list = Array.isArray(paths) ? paths : []
    choosePaths(list)
    return probeMany(list)
  })

  ipcMain.handle('project:save', async (_e, { json, filePath }) => {
    if (typeof json !== 'string') throw new Error('Projeto inválido')
    // Só grava direto num arquivo que o usuário já escolheu (abrir/salvar como) nesta sessão; senão abre o diálogo.
    let target = typeof filePath === 'string' && hasProjectExt(filePath) && knownProjects.has(norm(filePath)) ? filePath : null
    if (!target) {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Salvar projeto',
        defaultPath: 'projeto.edproj',
        filters: [{ name: 'Projeto', extensions: ['edproj'] }],
      })
      if (res.canceled || !res.filePath) return null
      target = hasProjectExt(res.filePath) ? res.filePath : res.filePath + '.edproj'
      uncTrust.trust(target)
    }
    knownProjects.add(norm(target))
    savedProjects.add(norm(target))
    writeFileAtomic(target, json, { backup: true })
    addRecent(target)
    return target
  })

  ipcMain.handle('project:open', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Abrir projeto',
      properties: ['openFile'],
      filters: [{ name: 'Projeto', extensions: ['edproj'] }],
    })
    if (res.canceled) return null
    const filePath = res.filePaths[0]
    uncTrust.trust(filePath)
    const opened = await openProjectFile(filePath)
    addRecent(filePath)
    return opened
  })

  exportQueue = new ExportQueue(FFMPEG, (jobs) => sendUi('export:jobs', jobs))
  ipcMain.handle('export:start', async (_e, payload) => {
    mediaAllowed.requireProject(payload && payload.project)
    const format = (payload.options && payload.options.format) || 'mp4'
    const FORMAT_NAMES = { mp4: 'Vídeo MP4', mov: 'Vídeo QuickTime', webm: 'Vídeo WebM', mp3: 'Áudio MP3', wav: 'Áudio WAV' }
    const base = ((payload.options && payload.options.fileName) || 'video').replace(/[\\/:*?"<>|]/g, '_')
    const st = readSettings()
    const dir = st.exportDir || st.lastExportDir
    const res = await dialog.showSaveDialog(mainWindow, {
      title: format === 'mp3' || format === 'wav' ? 'Exportar áudio' : 'Exportar vídeo',
      defaultPath: dir ? path.join(dir, `${base}.${format}`) : `${base}.${format}`,
      filters: [{ name: FORMAT_NAMES[format] || format, extensions: [format] }],
    })
    if (res.canceled || !res.filePath) return null
    uncTrust.choose(res.filePath)
    exportOutputs.add(norm(res.filePath))
    // Lembra a última pasta usada (a preferência pode fixar outra).
    writeSettings({ ...readSettings(), lastExportDir: path.dirname(res.filePath) })
    return { id: exportQueue.add(payload, res.filePath), outPath: res.filePath }
  })
  ipcMain.handle('export:cancel', (_e, id) => exportQueue.cancel(id))
  ipcMain.handle('export:clear', (_e, id) => exportQueue.clear(id))
  ipcMain.handle('export:list', () => exportQueue.list())

  ipcMain.handle('media:proxy', (_e, filePath) => {
    requireMedia(filePath)
    return makeProxy(filePath)
  })
  ipcMain.handle('audio:key', (_e, filePath, inPoint, duration) => {
    requireMedia(filePath)
    assertOptionalTimeRange(inPoint, duration)
    return detectKeyFile(FFMPEG, filePath, inPoint, duration)
  })
  // Só mídias já liberadas ou faixas de uma biblioteca de DJ que o usuário carregou.
  ipcMain.handle('media:probePaths', (_e, paths) =>
    probeMany((Array.isArray(paths) ? paths : []).filter((p) => isLocalPath(p) && (mediaAllowed.has(p) || djPaths.has(norm(p))) && fs.existsSync(p))),
  )

  // ---------- Bibliotecas de DJ (rekordbox XML, Traktor NML, Serato, Engine DJ) ----------
  ipcMain.handle('dj:detect', () => detectSources())
  ipcMain.handle('dj:load', async (_e, source, target) => {
    if (!['rekordbox', 'traktor', 'engine', 'serato'].includes(source)) throw new Error('Fonte desconhecida')
    let file = target
    if (file) {
      // Sem diálogo, só o local que o próprio programa detectou.
      const found = detectSources()[source]
      if (typeof file !== 'string' || !found || norm(file) !== norm(found)) throw new Error('Caminho de biblioteca inválido')
    } else {
      const found = detectSources()
      const pickers = {
        rekordbox: { title: 'Escolha o XML exportado pelo rekordbox (Arquivo → Exportar coleção em formato xml)', filters: [{ name: 'Coleção do rekordbox', extensions: ['xml'] }], properties: ['openFile'] },
        traktor: { title: 'Escolha o collection.nml do Traktor', defaultPath: found.traktor, filters: [{ name: 'Coleção do Traktor', extensions: ['nml'] }], properties: ['openFile'] },
        engine: { title: 'Escolha o m.db do Engine DJ (Engine Library/Database2)', defaultPath: found.engine, filters: [{ name: 'Banco do Engine DJ', extensions: ['db'] }], properties: ['openFile'] },
        serato: { title: 'Escolha a pasta das músicas analisadas no Serato', defaultPath: found.serato || app.getPath('music'), properties: ['openDirectory'] },
      }
      const res = await dialog.showOpenDialog(mainWindow, pickers[source])
      if (res.canceled || !res.filePaths[0]) return null
      file = res.filePaths[0]
      uncTrust.choose(file)
    }
    const lib = await loadLibrary(source, file)
    // Faixas na rede: só são consultadas se o usuário permitir.
    if (await confirmShares(lib.tracks.map((t) => t.path))) for (const t of lib.tracks) t.exists = !!t.path && isLocalPath(t.path) && fs.existsSync(t.path)
    for (const t of lib.tracks) if (t.exists) djPaths.add(norm(t.path))
    return lib
  })

  // ---------- Áudio de estúdio ----------
  const audioTools = new AudioTools(app.getPath('userData'), FFMPEG)
  const sendTools = (msg) => sendUi('vst:progress', msg)
  const probeOne = async (file) => (await probeMany([file]))[0]
  ipcMain.handle('audio:clean', (_e, filePath, inPoint, duration, level) => {
    requireMedia(filePath)
    return runTask('clean', async () => probeOne(await audioTools.clean(filePath, inPoint, duration, level)))
  })
  ipcMain.handle('vst:status', () => audioTools.status())
  ipcMain.handle('vst:install', () => audioTools.install(sendTools))
  ipcMain.handle('vst:scan', () => audioTools.scan())
  ipcMain.handle('vst:editor', (_e, pluginPath, state) => runTask('vst', () => audioTools.editor(pluginPath, state)))
  ipcMain.handle('vst:apply', (_e, filePath, inPoint, duration, pluginPath, state) => {
    requireMedia(filePath)
    return runTask('vst', async () => probeOne(await audioTools.apply(filePath, inPoint, duration, pluginPath, state)))
  })

  /** Salva uma gravação do microfone (WebM/Opus do MediaRecorder) e converte para WAV. */
  ipcMain.handle('record:save', async (_e, data) => {
    const dir = readSettings().recordDir || path.join(downloader.outDir, 'Gravações')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const webm = path.join(dir, `Gravação ${stamp}.webm`)
    const wav = webm.replace(/\.webm$/, '.wav')
    fs.writeFileSync(webm, Buffer.from(data))
    await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', webm, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s24le', wav])
    fs.rmSync(webm, { force: true })
    return probeOne(wav)
  })

  // ---------- Gravação de tela (vídeo, áudio do sistema e microfone em arquivos separados) ----------
  // A interface escolhe a fonte; o getDisplayMedia seguinte recebe essa fonte (e o áudio do sistema por loopback).
  let pendingCapture = null
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const sel = pendingCapture
    pendingCapture = null
    const source = sel && (await desktopCapturer.getSources({ types: ['screen', 'window'] })).find((s) => s.id === sel.sourceId)
    if (!source) return callback({})
    callback(sel.systemAudio && process.platform === 'win32' ? { video: source, audio: 'loopback' } : { video: source })
  })
  ipcMain.handle('screen:sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } })
    return sources
      .filter((s) => !mainWindow || s.id !== mainWindow.getMediaSourceId())
      .map((s) => ({ id: s.id, name: s.name, kind: s.id.startsWith('screen:') ? 'screen' : 'window', thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() }))
  })
  ipcMain.handle('screen:select', (_e, sourceId, systemAudio) => {
    pendingCapture = { sourceId, systemAudio }
  })
  ipcMain.handle('screen:hotkey', (_e, on) => {
    globalShortcut.unregister('CommandOrControl+Shift+F9')
    if (on) globalShortcut.register('CommandOrControl+Shift+F9', () => sendUi('screen:stop'))
  })
  ipcMain.handle('screen:minimize', (_e, on) => {
    if (!mainWindow) return
    if (on) mainWindow.minimize()
    else {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  // Os pedaços chegam enquanto grava e vão direto para o disco (gravações longas não ficam na memória).
  const screenJobs = new Map()
  ipcMain.handle('screen:begin', (_e, parts) => {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const dir = path.join(readSettings().recordDir || path.join(downloader.outDir, 'Gravações de tela'), `Tela ${stamp}`)
    fs.mkdirSync(dir, { recursive: true })
    const id = crypto.randomUUID()
    const files = {}
    if (!Array.isArray(parts) || parts.length === 0 || parts.length > 3) throw new Error('Fontes de gravação inválidas')
    for (const { key, mime } of parts) {
      if (!['video', 'system', 'mic'].includes(key) || files[key]) throw new Error('Fonte de gravação inválida')
      const raw = path.join(dir, `.${key}.${/mp4/.test(mime) ? 'mp4' : 'webm'}`)
      files[key] = { raw, mime, sink: openSink(raw) }
    }
    screenJobs.set(id, { dir, files })
    return id
  })
  ipcMain.handle('screen:chunk', (_e, id, key, data) => {
    const job = screenJobs.get(id)
    const f = job?.files[key]
    if (!f) return
    return f.sink.write(Buffer.from(data)).catch((err) => {
      throw new Error(`Falha ao gravar no disco (${err.message}). O que já foi gravado está em ${job.dir}`)
    })
  })
  const closeJob = (job) => Promise.all(Object.values(job.files).map((f) => f.sink.close()))
  ipcMain.handle('screen:discard', async (_e, id) => {
    const job = screenJobs.get(id)
    if (!job) return
    screenJobs.delete(id)
    await closeJob(job)
    // Depois de uma falha de disco, o que já foi gravado não é apagado.
    if (Object.values(job.files).some((f) => f.sink.error)) return
    fs.rmSync(job.dir, { recursive: true, force: true })
  })
  ipcMain.handle('screen:finish', async (_e, id) => {
    const job = screenJobs.get(id)
    if (!job) throw new Error('Gravação não encontrada')
    screenJobs.delete(id)
    await closeJob(job)
    const out = {}
    const names = { system: 'Áudio do sistema', mic: 'Microfone' }
    for (const [key, f] of Object.entries(job.files)) {
      if (!fs.existsSync(f.raw) || fs.statSync(f.raw).size === 0) continue
      let target
      if (key === 'video') {
        // H.264 vira MP4 sem recompressão (toca leve na prévia); VP8/VP9 ficam em WebM, só com a duração corrigida.
        const h264 = /avc1|h264/i.test(f.mime)
        target = path.join(job.dir, h264 ? 'Tela.mp4' : 'Tela.webm')
        await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', f.raw, '-map', '0:v:0', '-c', 'copy', '-avoid_negative_ts', 'make_zero', ...(h264 ? ['-movflags', '+faststart'] : []), target])
      } else {
        target = path.join(job.dir, `${names[key] || key}.wav`)
        await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', f.raw, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s24le', target])
      }
      // Com falha de disco a conversão pode ter saído curta: o original fica.
      if (!f.sink.error) fs.rmSync(f.raw, { force: true })
      out[key] = await probeOne(target)
    }
    return { dir: job.dir, ...out }
  })

  // ---------- Remoção de fundo (máscaras calculadas pela IA na interface) ----------
  const bgJobs = new Map()
  ipcMain.handle('bg:prepare', async (_e, filePath, inPoint, duration) => {
    requireMedia(filePath)
    assertTimeRange(inPoint, duration)
    const info = JSON.parse(await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', filePath]))
    const st = info.streams[0]
    // O FFmpeg já decodifica girado: o tamanho tem de ser o exibido.
    const size = displaySize(st)
    const [num, den] = String(st.r_frame_rate || '30/1').split('/').map(Number)
    const fps = Math.min(60, num / (den || 1)) || 30
    // Análise mais leve: 384 px e no máximo 20 quadros/s (a máscara é ampliada e repetida depois).
    const aFps = Math.min(fps, 20)
    const W = 384
    const H = Math.max(2, Math.round((W * size.height) / size.width / 2) * 2)
    const id = crypto.randomUUID()
    const dir = path.join(app.getPath('userData'), 'bgremove', id)
    fs.mkdirSync(dir, { recursive: true })
    const raw = path.join(dir, 'frames.rgb')
    await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', inPoint.toFixed(3), '-t', duration.toFixed(3), '-i', filePath, '-vf', `fps=${aFps},scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])
    const frames = Math.floor(fs.statSync(raw).size / (W * H * 3))
    const masks = path.join(dir, 'masks.gray')
    fs.writeFileSync(masks, Buffer.alloc(0))
    bgJobs.set(id, { dir, raw, masks, filePath, inPoint, duration, fps, aFps, W, H, srcW: size.width, srcH: size.height })
    return { id, url: mediaUrl(raw), width: W, height: H, frames, fps: aFps }
  })
  ipcMain.handle('bg:writeMasks', (_e, id, data) => {
    const job = bgJobs.get(id)
    if (job) fs.appendFileSync(job.masks, Buffer.from(data))
  })
  ipcMain.handle('bg:finish', async (_e, id, hasAudio) => {
    const job = bgJobs.get(id)
    if (!job) throw new Error('Tarefa não encontrada')
    const outDir = path.join(app.getPath('userData'), 'bgremoved')
    fs.mkdirSync(outDir, { recursive: true })
    const out = path.join(outDir, `${id}.webm`)
    const audio = hasAudio ? ['-map', '0:a:0?', '-c:a', 'libopus', '-b:a', '160k'] : ['-an']
    // Máscara em baixa resolução, ampliada e suavizada; vira o canal alfa do vídeo original (VP9 com transparência).
    await run(FFMPEG, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', job.inPoint.toFixed(3), '-t', job.duration.toFixed(3), '-i', job.filePath,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${job.W}x${job.H}`, '-r', String(job.aFps), '-i', job.masks,
      '-filter_complex', `[0:v]fps=${job.fps},format=rgba[v];[1:v]fps=${job.fps},scale=${job.srcW}:${job.srcH}:flags=bicubic,gblur=sigma=1.2,format=gray[m];[v][m]alphamerge,format=yuva420p[out]`,
      '-map', '[out]', ...audio,
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-crf', '28', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4',
      '-shortest', out,
    ])
    fs.rmSync(job.dir, { recursive: true, force: true })
    bgJobs.delete(id)
    const probed = (await probeMany([out]))[0]
    if (probed.ok) probed.media.alpha = true
    return probed
  })
  ipcMain.handle('bg:cancel', (_e, id) => {
    const job = bgJobs.get(id)
    if (job) fs.rmSync(job.dir, { recursive: true, force: true })
    bgJobs.delete(id)
  })

  /** Quadro parado (PNG) da mídia no instante `time` da fonte. */
  ipcMain.handle('media:frame', (_e, filePath, time) => {
    requireMedia(filePath)
    if (!Number.isFinite(time) || time < 0) throw new Error('Instante inválido')
    return runTask('freeze', async () => {
      const dir = path.join(app.getPath('userData'), 'frames')
      fs.mkdirSync(dir, { recursive: true })
      const out = path.join(dir, `${fileCacheKey(filePath, time.toFixed(3))}.png`)
      if (!fs.existsSync(out)) {
        const tmp = out.replace(/\.png$/, `.${crypto.randomUUID()}.parcial.png`)
        try {
          await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', time.toFixed(3), '-i', filePath, '-frames:v', '1', tmp])
          fs.renameSync(tmp, out)
        } finally {
          fs.rmSync(tmp, { force: true })
        }
      }
      return (await probeMany([out]))[0]
    })
  })

  /**
   * Versão invertida do trecho [inPoint, inPoint+duration]. Inverte em blocos de 4 s
   * (o filtro reverse guarda o bloco inteiro na memória) e junta os blocos em ordem inversa.
   */
  const reverseJobs = new Map()
  const reverse = async (filePath, inPoint, duration, hasAudio) => {
    const key = fileCacheKey(filePath, inPoint.toFixed(3), duration.toFixed(3), !!hasAudio)
    const dir = path.join(app.getPath('userData'), 'reversed')
    const out = path.join(dir, `${key}.mp4`)
    // Duas chamadas iguais ao mesmo tempo esperam o mesmo trabalho (a segunda apagaria a pasta de trabalho da primeira).
    if (reverseJobs.has(key)) await reverseJobs.get(key)
    if (!fs.existsSync(out)) {
      const work = path.join(dir, key)
      const tmpOut = path.join(dir, `${key}.parcial.mp4`)
      let done
      reverseJobs.set(key, new Promise((r) => (done = r)))
      try {
      fs.mkdirSync(work, { recursive: true })
      const CHUNK = 4
      const count = Math.max(1, Math.ceil(duration / CHUNK))
      const parts = []
      for (let i = 0; i < count; i++) {
        const start = inPoint + i * CHUNK
        const len = Math.min(CHUNK, inPoint + duration - start)
        const part = path.join(work, `p${String(i).padStart(4, '0')}.mp4`)
        const audio = hasAudio ? ['-af', 'areverse', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : ['-an']
        await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', start.toFixed(3), '-t', len.toFixed(3), '-i', filePath, '-vf', 'reverse', ...audio, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', part])
        parts.push(part)
      }
      const list = path.join(work, 'list.txt')
      fs.writeFileSync(list, parts.reverse().map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
      await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', tmpOut])
      fs.renameSync(tmpOut, out)
      } finally {
        // Em falha ou cancelamento nada fica para trás (nem a pasta de trabalho, nem o arquivo parcial).
        fs.rmSync(work, { recursive: true, force: true })
        fs.rmSync(tmpOut, { force: true })
        reverseJobs.delete(key)
        done()
      }
    }
    return (await probeMany([out]))[0]
  }
  ipcMain.handle('media:reverse', (_e, filePath, inPoint, duration, hasAudio) => {
    requireMedia(filePath)
    assertTimeRange(inPoint, duration)
    return runTask('reverse', () => reverse(filePath, inPoint, duration, hasAudio))
  })

  ipcMain.handle('lut:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Escolher LUT',
      properties: ['openFile'],
      filters: [{ name: 'LUT 3D', extensions: ['cube'] }],
    })
    if (res.canceled) return null
    uncTrust.choose(res.filePaths[0])
    return res.filePaths[0]
  })

  ipcMain.handle('file:readText', (_e, filePath) => {
    if (!isLocalPath(filePath) || path.extname(filePath).toLowerCase() !== '.cube') throw new Error('Somente arquivos .cube')
    return fs.readFileSync(filePath, 'utf8')
  })

  const mixdown = (args) =>
    new Promise((resolve, reject) => {
      const proc = spawn(FFMPEG, args, { windowsHide: true })
      const chunks = []
      let err = ''
      proc.stdout.on('data', (c) => chunks.push(c))
      proc.stderr.on('data', (c) => (err += c.toString()))
      proc.on('error', reject)
      proc.on('close', (code) => {
        if (code !== 0) return reject(new Error('FFmpeg falhou ao mixar o áudio:\n' + err.slice(-1500)))
        const buf = Buffer.concat(chunks)
        resolve(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
      })
    })
  ipcMain.handle('audio:mixdown', async (_e, project, sampleRate) => {
    mediaAllowed.requireProject(project)
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'miszt-studio-mix-'))
    try {
      return await mixdown(buildMixdownArgs(project, sampleRate, workDir))
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true })
    }
  })

  ipcMain.handle('autosave:write', (_e, json) => writeAutosave(autosavePath(), json, mediaAllowed))

  const settings = readSettings()
  const downloader = new Downloader(app.getPath('userData'), FFMPEG, settings.downloadDir || path.join(app.getPath('videos'), 'Miszt Studio'))
  ipcMain.handle('ytdlp:pickFolder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Escolha onde salvar os downloads',
      defaultPath: downloader.outDir,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (res.canceled || !res.filePaths[0]) return downloader.outDir
    downloader.outDir = res.filePaths[0]
    uncTrust.choose(downloader.outDir)
    writeSettings({ ...readSettings(), downloadDir: downloader.outDir })
    return downloader.outDir
  })
  ipcMain.handle('settings:get', () => ({ ...readSettings(), downloadDir: downloader.outDir, version: app.getVersion(), packaged: app.isPackaged }))
  ipcMain.handle('settings:set', (_e, raw) => {
    const patch = sanitizeSettingsPatch(raw, (d) => {
      try {
        return fs.statSync(d).isDirectory()
      } catch {
        return false
      }
    })
    const next = { ...readSettings(), ...patch }
    writeSettings(next)
    if (patch.downloadDir) downloader.outDir = patch.downloadDir
    if ('checkUpdates' in patch) updater.setEnabled(!!patch.checkUpdates)
    return { ...next, downloadDir: downloader.outDir, version: app.getVersion(), packaged: app.isPackaged }
  })
  ipcMain.handle('settings:pickFolder', async (_e, title, current) => {
    const res = await dialog.showOpenDialog(mainWindow, { title, defaultPath: current || downloader.outDir, properties: ['openDirectory', 'createDirectory'] })
    if (res.canceled || !res.filePaths[0]) return null
    uncTrust.choose(res.filePaths[0])
    return res.filePaths[0]
  })
  const updater = setupUpdater(() => mainWindow, readSettings().checkUpdates)
  ipcMain.handle('update:check', () => updater.check(true))
  ipcMain.handle('update:install', () => updater.install())

  const library = new Library(`MisztStudio/${app.getVersion()}`)
  ipcMain.handle('library:search', (_e, opts) => library.search(opts))
  ipcMain.handle('library:cancel', () => library.cancel())
  ipcMain.handle('library:download', async (_e, item) => {
    const file = await library.download(item, path.join(downloader.outDir, 'Biblioteca CC'), (p) => sendUi('library:progress', { id: item.id, progress: p }))
    return probeOne(file)
  })
  const sendDl = (msg) => sendUi('ytdlp:progress', msg)
  ipcMain.handle('ytdlp:status', () => downloader.status())
  ipcMain.handle('ytdlp:install', () => downloader.install(sendDl))
  ipcMain.handle('ytdlp:update', () => downloader.update())
  ipcMain.handle('ytdlp:info', (_e, url) => downloader.info(url))
  ipcMain.handle('ytdlp:search', (_e, query) => downloader.search(query))
  ipcMain.handle('ytdlp:cancel', () => downloader.cancel())
  ipcMain.handle('ytdlp:download', async (_e, url, preset) => {
    const file = await downloader.download(url, preset, sendDl)
    return (await probeMany([file]))[0]
  })

  const stems = new StemEngine(app.getPath('userData'), FFMPEG)
  const sendStems = (msg) => sendUi('stems:progress', msg)
  ipcMain.handle('stems:status', () => stems.status())
  ipcMain.handle('stems:install', (_e, variant) => stems.install(variant, sendStems))
  ipcMain.handle('stems:cancel', () => stems.cancel())
  ipcMain.handle('stems:separate', async (_e, req) => {
    requireMedia(req?.filePath)
    const result = await stems.separate(req, sendStems)
    const probed = await probeMany(result.map((s) => s.path))
    return result.map((s, i) => ({ name: s.name, probe: probed[i] }))
  })

  ipcMain.handle('autosave:read', async () => {
    await confirmShares(autosavePaths(autosavePath()))
    return readAutosave(autosavePath(), mediaAllowed)
  })

  // Faxina de restos de tarefas interrompidas, sem atrasar a abertura da janela.
  setTimeout(() => {
    try {
      cleanupCaches({ userData: app.getPath('userData'), tmp: os.tmpdir() })
    } catch {
      // limpeza é um extra
    }
  }, 30000)

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

async function probeMany(paths) {
  const results = []
  for (const p of paths) {
    try {
      results.push({ ok: true, media: await probe(p) })
    } catch (err) {
      results.push({ ok: false, path: p, error: String(err.message || err) })
    }
  }
  return results
}

app.on('before-quit', () => killAll())
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  killAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
