import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Captions,
  ClipboardPaste,
  Copy,
  CopyPlus,
  FolderOpen,
  Gauge,
  Home,
  MousePointer2,
  Plus,
  Redo2,
  RotateCcw,
  Rows3,
  Save,
  Scissors,
  ScissorsLineDashed,
  SlidersHorizontal,
  SlidersVertical,
  Sparkles,
  Split,
  Trash2,
  Type,
  Undo2,
  Upload,
  Zap,
  Drum,
  Flag,
  TrendingUp,
  Snowflake,
  Rewind,
  BetweenHorizontalStart,
  Eraser,
  AudioWaveform,
  Plug,
  Mic,
  MonitorPlay,
  History as HistoryIcon,
  Settings,
  Radio,
  Disc3,
  Film,
  Loader2,
} from 'lucide-react'
import type { Clip } from './types'
import { parseProjectJson } from './projectFile'
import { clipChanged, controlOwnsKey, isCanceled, mediaRemovalWarning, startupPlan } from './guards'
import { defaultTransform } from './anim'
import { clock } from './clock'
import { ExportDialog } from './components/ExportDialog'
import { Intro } from './components/Intro'
import { LinkImportDialog } from './components/LinkImportDialog'
import { BgRemoveDialog } from './components/BgRemoveDialog'
import { VstDialog } from './components/VstDialog'
import { RecordDialog } from './components/RecordDialog'
import { ExportQueue } from './components/ExportQueue'
import { HistoryPanel } from './components/HistoryPanel'
import { PreferencesDialog } from './components/PreferencesDialog'
import { LiveMicDialog } from './components/LiveMicDialog'
import { LibraryDialog } from './components/LibraryDialog'
import { DjView } from './components/dj/DjView'
import { CleanDialog } from './components/CleanDialog'
import { DjMixer } from './dj'
import { LiveVoice } from './live'
import { buildKeymap, comboOf, shortcutLabel, type ShortcutId } from './shortcuts'
import { ScreenRecordDialog } from './components/ScreenRecordDialog'
import { detectBeats } from './beats'
import { getPeaks } from './waveform'
import type { ExportOptions } from './types'
import { ContextMenu, type MenuItem, type MenuState } from './ui/ContextMenu'
import { PlaybackEngine } from './engine'
import { projectDuration, SPEED_RAMPS, uid, useProject, type Template } from './store'
import type { AppSettings, CleanOptions, DjLibrary, ExportPayload, Media, ProbeResult, Project, UpdateStatus } from './types'
import { colorMatrix } from './color'
import { FRAME_ANIMATIONS, renderTextPng, renderTextSequence } from './text'
import { MediaBin } from './components/MediaBin'
import { Preview } from './components/Preview'
import { Timeline } from './components/Timeline'
import { Inspector } from './components/Inspector'
import { Mixer } from './components/Mixer'
import { CaptionsDialog } from './components/Dialogs'
import { StemsDialog } from './components/StemsDialog'
import { Welcome } from './components/Welcome'
import { IconButton, Segmented } from './components/controls'
import { useFeedback } from './ui/feedback'
import logoUrl from '../build/icon.png'

/** Codecs que o Chromium decodifica bem; outros (HEVC, ProRes…) precisam de proxy. */
const PLAYABLE = new Set(['h264', 'vp8', 'vp9', 'av1', 'theora', 'mpeg4'])
const needsProxy = (m: Media, mode: AppSettings['proxyMode'] = 'auto') =>
  m.kind === 'video' && !m.proxy && mode !== 'never' && (mode === 'always' || (m.codec && !PLAYABLE.has(m.codec)) || m.width * m.height > 1920 * 1080 * 1.1)
const errorText = (err: unknown) => String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type Task = { kind: 'clean' | 'reverse' | 'freeze'; label: string; canceled: boolean }

export function App() {
  const { project, history, dispatch, undo, redo, checkpoint, jump, canUndo, canRedo } = useProject()
  const { toast, confirm } = useFeedback()
  // Última versão do projeto, para quem termina depois de uma espera.
  const projectRef = useRef(project)
  projectRef.current = project
  const [screen, setScreen] = useState<'loading' | 'welcome' | 'editor' | 'dj'>('loading')
  const [showIntro, setShowIntro] = useState(true)
  const [recovery, setRecovery] = useState<{ json: string; savedAt: number } | null>(null)
  /** Mídias do projeto cujo arquivo não existe mais no disco (movido ou apagado). */
  const [missingMedia, setMissingMedia] = useState<Set<string>>(new Set())
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selection, setSelection] = useState<string[]>([])
  const [selectedTrack, setSelectedTrack] = useState<string | null>(null)
  const [zoom, setZoom] = useState(40)
  const [bottom, setBottom] = useState<'timeline' | 'mixer'>('timeline')
  const [dialog, setDialog] = useState<'captions' | null>(null)
  const [stemsClip, setStemsClip] = useState<string | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [cleanClip, setCleanClip] = useState<string | null>(null)
  const [bgClip, setBgClip] = useState<string | null>(null)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [savedProject, setSavedProject] = useState<Project | null>(null)
  const [proxyProgress, setProxyProgress] = useState<Record<string, number>>({})
  const engine = useMemo(() => new PlaybackEngine(), [])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const live = useMemo(() => new LiveVoice(), [])
  const [liveOpen, setLiveOpen] = useState(false)
  const [liveOn, setLiveOn] = useState(false)
  // Modo DJ: o mixer é criado na primeira vez e continua vivo ao voltar para o editor.
  const djRef = useRef<DjMixer | null>(null)
  const [djLibrary, setDjLibrary] = useState<DjLibrary | null>(null)
  const openDj = () => {
    setPlaying(false)
    djRef.current ??= new DjMixer()
    setScreen('dj')
  }
  const backToEditor = () => {
    // Sem gravação em andamento, os decks param ao voltar para a edição.
    if (djRef.current && !djRef.current.recording) for (const d of djRef.current.decks) d.pause()
    setScreen('editor')
  }
  useEffect(() => live.subscribe(() => setLiveOn(live.running)), [live])
  const shortcuts = settings?.shortcuts
  const key = useCallback((id: ShortcutId) => shortcutLabel(id, shortcuts), [shortcuts])

  useEffect(() => {
    void window.api.getSettings().then(setSettings)
  }, [])
  const changeSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s))
    setSettings(await window.api.setSettings(patch))
  }, [])
  useEffect(() => engine.setQuality(settings?.previewQuality === 'half' ? 0.5 : settings?.previewQuality === 'quarter' ? 0.25 : 1), [engine, settings?.previewQuality])
  const duration = projectDuration(project)

  // Relógio de reprodução: o cursor (clock) anda a cada quadro fora do React;
  // o estado `time` do app só é atualizado algumas vezes por segundo durante a reprodução.
  const anchor = useRef({ startNow: 0, startTime: 0 })
  useEffect(() => {
    if (!playing) return
    anchor.current = { startNow: performance.now(), startTime: time }
    let raf = 0
    let lastState = 0
    const loop = (now: number) => {
      const t = anchor.current.startTime + (now - anchor.current.startNow) / 1000
      if (t >= duration) {
        clock.set(duration)
        setTime(duration)
        setPlaying(false)
        return
      }
      clock.set(t)
      engine.update(t, true)
      if (now - lastState > 150) {
        lastState = now
        setTime(t)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
    // `time` só serve de ponto de partida quando a reprodução começa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, duration])

  useEffect(() => engine.setProject(project), [engine, project])
  useEffect(() => {
    if (!playing) engine.update(time, false)
  }, [engine, time, playing])
  useEffect(() => {
    if (playing) engine.update(clock.get(), true)
  }, [engine, playing])
  useEffect(() => () => engine.dispose(), [engine])
  // Ao fechar o programa/recarregar, libera o contexto de áudio do modo DJ (ele roda desde a primeira visita).
  useEffect(() => () => djRef.current?.dispose(), [])

  const seek = useCallback((t: number) => {
    const clamped = Math.max(0, t)
    anchor.current = { startNow: performance.now(), startTime: clamped }
    clock.set(clamped)
    setTime(clamped)
  }, [])

  const togglePlay = useCallback(() => {
    if (duration <= 0) return
    if (playing) {
      // Para exatamente na posição do relógio, não no último quadro desenhado.
      seek(Math.min(duration, anchor.current.startTime + (performance.now() - anchor.current.startNow) / 1000))
      setPlaying(false)
    } else {
      if (time >= duration - 0.01) seek(0)
      setPlaying(true)
    }
  }, [duration, time, playing, seek])

  // ---------- Proxies ----------
  useEffect(() => window.api.onProxyProgress((path, value) => setProxyProgress((p) => (path in p ? { ...p, [path]: value } : p))), [])

  const requestProxy = useCallback(
    (m: Pick<Media, 'id' | 'path' | 'name'>) => {
      setProxyProgress((p) => ({ ...p, [m.path]: 0 }))
      window.api
        .makeProxy(m.path)
        .then((url) => {
          dispatch({ type: 'updateMedia', id: m.id, patch: { proxy: url } })
          toast.success('Proxy pronto', { detail: `${m.name} agora roda leve na prévia.` })
        })
        .catch((err) => toast.error('Não foi possível gerar o proxy', { detail: `${m.name}: ${errorText(err)}` }))
        .finally(() =>
          setProxyProgress((p) => {
            const next = { ...p }
            delete next[m.path]
            return next
          }),
        )
    },
    [dispatch, toast],
  )

  const addProbed = useCallback(
    (results: ProbeResult[]) => {
      const fresh: Media[] = []
      const errors: string[] = []
      const known = new Set(Object.values(project.media).map((m) => m.path))
      for (const r of results) {
        if (!r.ok) errors.push(`${r.path.split(/[\\/]/).pop()}: ${r.error}`)
        else if (!known.has(r.media.path)) fresh.push({ ...r.media, id: uid() })
      }
      if (fresh.length) {
        dispatch({ type: 'addMedia', media: fresh })
        toast.success(fresh.length === 1 ? 'Mídia importada' : `${fresh.length} mídias importadas`, { detail: fresh.map((m) => m.name).join(', ') })
      }
      for (const m of fresh) if (needsProxy(m, settings?.proxyMode)) requestProxy(m)
      if (errors.length) toast.error('Alguns arquivos não foram importados', { detail: errors.join(' · ') })
    },
    [project.media, dispatch, requestProxy, toast, settings?.proxyMode],
  )

  const importMedia = async () => addProbed(await window.api.importMedia())

  // ---------- Edição ----------
  // O estado `time` só atualiza a cada 150 ms durante a reprodução; as edições usam o relógio, que é exato.
  const split = useCallback(() => {
    const at = clock.get()
    const under = project.clips.filter((c) => at > c.start && at < c.start + c.duration)
    const ids = selection.length ? under.filter((c) => selection.includes(c.id)).map((c) => c.id) : under.map((c) => c.id)
    if (ids.length) dispatch({ type: 'split', time: at, ids })
  }, [project.clips, selection, dispatch])

  const removeSelected = useCallback(() => {
    if (!selection.length) return
    dispatch({ type: 'removeClips', ids: selection })
    setSelection([])
  }, [selection, dispatch])

  const addText = useCallback(
    (at = clock.get(), trackId?: string) => {
      dispatch({ type: 'addText', start: at, trackId })
      setSelectedTrack(null)
    },
    [dispatch],
  )

  // ---------- Área de transferência (clipes) ----------
  const clipboard = useRef<Clip[]>([])
  const [clipboardSize, setClipboardSize] = useState(0)

  const copySelection = useCallback(
    (ids = selection) => {
      const clips = project.clips.filter((c) => ids.includes(c.id))
      if (!clips.length) return false
      clipboard.current = structuredClone(clips)
      setClipboardSize(clips.length)
      return true
    },
    [project.clips, selection],
  )

  /** Cola os clipes copiados a partir de `at`, mantendo as distâncias entre eles. */
  const paste = useCallback(
    (at = clock.get(), trackId?: string) => {
      const src = clipboard.current
      if (!src.length) return
      const first = Math.min(...src.map((c) => c.start))
      const targetKind = trackId ? project.tracks.find((t) => t.id === trackId)?.kind : undefined
      const clips = src.map((c) => {
        const kind = project.tracks.find((t) => t.id === c.trackId)?.kind
        return { ...structuredClone(c), id: uid(), start: at + (c.start - first), trackId: trackId && targetKind === kind ? trackId : c.trackId }
      })
      dispatch({ type: 'insertClips', clips })
      setSelection(clips.map((c) => c.id))
    },
    [project.tracks, dispatch],
  )

  const duplicate = useCallback(
    (ids = selection) => {
      const src = project.clips.filter((c) => ids.includes(c.id))
      if (!src.length) return
      const first = Math.min(...src.map((c) => c.start))
      const last = Math.max(...src.map((c) => c.start + c.duration))
      const clips = src.map((c) => ({ ...structuredClone(c), id: uid(), start: last + (c.start - first) }))
      dispatch({ type: 'insertClips', clips })
      setSelection(clips.map((c) => c.id))
    },
    [project.clips, selection, dispatch],
  )

  const cut = useCallback(
    (ids = selection) => {
      if (!copySelection(ids)) return
      dispatch({ type: 'removeClips', ids })
      setSelection([])
    },
    [copySelection, selection, dispatch],
  )

  // ---------- Edição rápida ----------
  const rippleDelete = useCallback(
    (ids = selection) => {
      if (!ids.length) return
      dispatch({ type: 'rippleDelete', ids })
      setSelection([])
    },
    [selection, dispatch],
  )

  // ---------- Processamentos longos ----------
  // Um por vez: com indicador na tela, Cancelar, e sem aplicar o resultado num clipe que mudou nesse meio-tempo.
  const taskRef = useRef<Task | null>(null)
  const [task, setTask] = useState<Task | null>(null)

  const runTask = useCallback(
    async (kind: Task['kind'], label: string, clip: Clip, errorTitle: string, work: () => Promise<ProbeResult>, apply: (r: ProbeResult & { ok: true }, now: Clip) => void) => {
      if (taskRef.current) {
        toast.info('Aguarde o processamento atual terminar', { detail: taskRef.current.label })
        return
      }
      const current: Task = { kind, label, canceled: false }
      taskRef.current = current
      setTask(current)
      try {
        const r = await work()
        if (current.canceled) throw new Error('Tarefa cancelada')
        if (!r.ok) throw new Error(r.error)
        const now = projectRef.current.clips.find((c) => c.id === clip.id)
        if (!now || clipChanged(clip, now)) {
          toast.warning('O clipe mudou durante o processamento', { detail: 'O resultado não foi aplicado. Faça de novo no clipe atual.', duration: 9000 })
          return
        }
        apply(r, now)
      } catch (err) {
        if (current.canceled || isCanceled(err)) toast.info('Processamento cancelado')
        else toast.error(errorTitle, { detail: errorText(err) })
      } finally {
        taskRef.current = null
        setTask(null)
      }
    },
    [toast],
  )

  const cancelTask = () => {
    const current = taskRef.current
    if (!current || current.canceled) return
    current.canceled = true
    setTask({ ...current })
    void window.api.cancelTask(current.kind).catch(() => undefined)
  }

  const freezeFrame = useCallback(
    async (clip: Clip) => {
      const media = clip.mediaId ? project.media[clip.mediaId] : undefined
      if (!media || media.kind !== 'video') return
      const at = clock.get()
      if (at - clip.start <= 0.1 || at >= clip.start + clip.duration - 0.1) {
        toast.info('Posicione o cursor dentro do clipe', { detail: 'O quadro é congelado no ponto do cursor, longe das bordas do clipe.' })
        return
      }
      const src = clip.in + (at - clip.start) * (clip.speed || 1)
      await runTask('freeze', 'Congelando o quadro…', clip, 'Não foi possível congelar o quadro', () => window.api.extractFrame(media.path, src), (r, now) => {
        // O clipe pode ter sido movido: o quadro continua no mesmo ponto dele.
        dispatch({ type: 'freezeFrame', clipId: clip.id, at: now.start + (at - clip.start), media: { ...r.media, id: uid(), name: `Quadro de ${media.name}` }, duration: 2 })
        toast.success('Quadro congelado', { detail: '2 s de imagem parada inseridos no cursor.' })
      })
    },
    [project.media, runTask, dispatch, toast],
  )

  const reverseClip = useCallback(
    async (clip: Clip) => {
      const media = clip.mediaId ? project.media[clip.mediaId] : undefined
      if (!media || media.kind !== 'video') return
      await runTask('reverse', 'Invertendo o clipe…', clip, 'Não foi possível inverter', () => window.api.reverseMedia(media.path, clip.in, clip.duration * (clip.speed || 1), media.hasAudio), (r) => {
        dispatch({ type: 'replaceClipMedia', clipId: clip.id, media: { ...r.media, id: uid(), name: `${media.name} (reverso)` } })
        toast.success('Clipe invertido')
      })
    },
    [project.media, runTask, dispatch, toast],
  )

  // ---------- Áudio de estúdio ----------
  const [vstClip, setVstClip] = useState<string | null>(null)
  const [recordOpen, setRecordOpen] = useState(false)
  const [screenOpen, setScreenOpen] = useState(false)

  /** Usa um áudio processado do trecho do clipe: em vídeo, separa o áudio; em áudio, troca a mídia. */
  const applyProcessedAudio = useCallback(
    (clip: Clip, r: ProbeResult, suffix: string) => {
      const media = clip.mediaId ? projectRef.current.media[clip.mediaId] : undefined
      if (!media || !r.ok) {
        toast.error('Não foi possível processar o áudio', { detail: r.ok ? undefined : r.error })
        return false
      }
      const processed = { ...r.media, id: uid(), name: `${media.name} (${suffix})` }
      if (media.kind === 'video') dispatch({ type: 'detachAudio', clipId: clip.id, media: processed })
      else dispatch({ type: 'replaceClipMedia', clipId: clip.id, media: processed })
      return true
    },
    [dispatch, toast],
  )

  const cleanVoice = useCallback(
    async (clip: Clip, level: 'light' | 'medium' | 'strong' | CleanOptions) => {
      const media = clip.mediaId ? project.media[clip.mediaId] : undefined
      if (!media) return
      await runTask('clean', 'Limpando a voz…', clip, 'Não foi possível limpar a voz', () => window.api.cleanAudio(media.path, clip.in, clip.duration * (clip.speed || 1), level), (r, now) => {
        if (applyProcessedAudio(now, r, 'voz limpa')) toast.success('Ruído removido', { detail: media.kind === 'video' ? 'O áudio limpo foi para uma trilha de áudio.' : undefined })
      })
    },
    [project.media, runTask, applyProcessedAudio, toast],
  )

  // ---------- Batidas ----------
  const detectBeatsFor = useCallback(
    async (mediaId: string) => {
      const media = project.media[mediaId]
      if (!media) return
      toast.info('Analisando o ritmo…', { detail: media.name, duration: 2000 })
      const peaks = await getPeaks(media)
      const grid = peaks ? detectBeats(peaks) : null
      if (!grid) {
        toast.warning('Não encontrei um ritmo claro', { detail: 'A detecção funciona melhor em músicas com batida marcada.' })
        return
      }
      dispatch({ type: 'updateMedia', id: mediaId, patch: { beats: grid } })
      toast.success(`${grid.bpm} BPM`, { detail: 'As batidas aparecem no clipe e os cortes grudam nelas.' })
    },
    [project.media, dispatch, toast],
  )

  // ---------- Menus de contexto ----------
  const [menu, setMenu] = useState<MenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const openClipMenu = (e: React.MouseEvent, clip: Clip) => {
    e.preventDefault()
    e.stopPropagation()
    const ids = selection.includes(clip.id) ? selection : [clip.id]
    setSelection(ids)
    setSelectedTrack(null)
    const media = clip.mediaId ? project.media[clip.mediaId] : undefined
    const inside = time > clip.start && time < clip.start + clip.duration
    const timed = media && media.kind !== 'image'
    const audible = media && media.kind !== 'image' && media.hasAudio && !clip.audioDetached
    const visual = media && media.kind !== 'audio'
    const items: MenuItem[] = [
      { label: 'Copiar', icon: Copy, shortcut: 'Ctrl+C', onClick: () => copySelection(ids) },
      { label: 'Recortar', icon: ScissorsLineDashed, shortcut: 'Ctrl+X', onClick: () => cut(ids) },
      { label: 'Colar no cursor', icon: ClipboardPaste, shortcut: 'Ctrl+V', disabled: !clipboardSize, onClick: () => paste() },
      { label: 'Duplicar', icon: CopyPlus, shortcut: 'Ctrl+D', onClick: () => duplicate(ids) },
      { separator: true },
      { label: 'Dividir no cursor', icon: Scissors, shortcut: 'S', disabled: !inside, onClick: () => dispatch({ type: 'split', time, ids: [clip.id] }) },
    ]
    if (timed) {
      items.push({
        label: 'Velocidade',
        icon: Gauge,
        submenu: [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4].map((s) => ({ label: `${s}×`, checked: Math.abs((clip.speed || 1) - s) < 1e-3, onClick: () => dispatch({ type: 'setSpeed', id: clip.id, speed: s }) })),
      })
      items.push({ label: 'Rampa de velocidade', icon: TrendingUp, submenu: SPEED_RAMPS.map((r) => ({ label: r.name, onClick: () => dispatch({ type: 'speedRamp', clipId: clip.id, factors: r.factors }) })) })
    }
    if (media?.kind === 'video') {
      items.push({ label: 'Congelar quadro no cursor', icon: Snowflake, disabled: !!task, onClick: () => void freezeFrame(clip) })
      items.push({ label: 'Inverter (reverso)', icon: Rewind, disabled: !!task, onClick: () => void reverseClip(clip) })
      items.push({ label: 'Remover fundo (IA)…', icon: Eraser, onClick: () => setBgClip(clip.id) })
    }
    if (media?.kind === 'video' && media.hasAudio && !clip.audioDetached) items.push({ label: 'Separar áudio do vídeo', icon: Split, onClick: () => dispatch({ type: 'detachAudio', clipId: clip.id }) })
    if (audible) items.push({ label: 'Separar voz e instrumentos…', icon: Sparkles, onClick: () => setStemsClip(clip.id) })
    if (audible) {
      items.push({ label: 'Limpar voz (remover ruído)', icon: AudioWaveform, disabled: !!task, submenu: [
        { label: 'Leve', onClick: () => void cleanVoice(clip, 'light') },
        { label: 'Média', onClick: () => void cleanVoice(clip, 'medium') },
        { label: 'Forte', onClick: () => void cleanVoice(clip, 'strong') },
        { label: 'Ajustar…', onClick: () => setCleanClip(clip.id) },
      ] })
      items.push({ label: 'Plugin VST3…', icon: Plug, onClick: () => setVstClip(clip.id) })
    }
    if (audible && media) items.push({ label: media.beats ? `Batidas: ${media.beats.bpm} BPM (detectar de novo)` : 'Detectar batidas', icon: Drum, onClick: () => detectBeatsFor(media.id) })
    if (visual) {
      items.push({ separator: true })
      items.push({ label: 'Restaurar transformação', icon: RotateCcw, onClick: () => dispatch({ type: 'updateClip', id: clip.id, patch: { transform: defaultTransform(), keyframes: {} } }) })
    }
    items.push(
      { separator: true },
      { label: 'Excluir e fechar o buraco', icon: BetweenHorizontalStart, shortcut: 'Shift+Del', danger: true, onClick: () => rippleDelete(ids) },
      { label: ids.length > 1 ? `Excluir ${ids.length} clipes` : 'Excluir', icon: Trash2, shortcut: 'Del', danger: true, onClick: () => dispatch({ type: 'removeClips', ids }) },
    )
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const openTimelineMenu = (e: React.MouseEvent, clip: Clip | null, trackId: string, at: number) => {
    if (clip) return openClipMenu(e, clip)
    e.preventDefault()
    const track = project.tracks.find((t) => t.id === trackId)
    if (!track) return
    const sameKind = project.tracks.filter((t) => t.kind === track.kind).length
    const items: MenuItem[] = [
      { label: clipboardSize > 1 ? `Colar ${clipboardSize} clipes aqui` : 'Colar aqui', icon: ClipboardPaste, disabled: !clipboardSize, onClick: () => paste(at, trackId) },
    ]
    if (track.kind === 'video') items.push({ label: 'Adicionar texto aqui', icon: Type, onClick: () => addText(at, trackId) })
    items.push(
      { separator: true },
      { label: 'Mover o cursor para cá', icon: MousePointer2, onClick: () => seek(at) },
      { label: 'Marcador aqui', icon: Flag, shortcut: 'M', onClick: () => dispatch({ type: 'toggleMarker', t: at }) },
      { label: 'Efeitos da trilha', icon: SlidersHorizontal, onClick: () => setSelectedTrack(trackId) },
      { separator: true },
      { label: 'Remover trilha', icon: Trash2, danger: true, disabled: sameKind <= 1, onClick: () => dispatch({ type: 'removeTrack', id: trackId }) },
    )
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const openMediaMenu = (e: React.MouseEvent, media: Media) => {
    e.preventDefault()
    const items: MenuItem[] = [{ label: 'Adicionar no cursor', icon: Plus, onClick: () => dispatch({ type: 'addClip', mediaId: media.id, start: time }) }]
    if (media.kind === 'video' && !media.proxy && proxyProgress[media.path] === undefined) items.push({ label: 'Gerar proxy', icon: Zap, onClick: () => requestProxy(media) })
    if (missingMedia.has(media.id)) items.unshift({ label: 'Localizar arquivo…', icon: FolderOpen, onClick: () => void relinkMedia(media.id) })
    items.push(
      { label: 'Mostrar na pasta', icon: FolderOpen, onClick: () => void window.api.showInFolder(media.path) },
      { separator: true },
      { label: 'Remover do projeto', icon: Trash2, danger: true, onClick: () => void removeMedia(media.id) },
    )
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  /** Remover uma mídia leva junto os clipes que a usam: avisa antes. */
  const removeMedia = async (mediaId: string) => {
    const warning = mediaRemovalWarning(projectRef.current, mediaId)
    if (warning && !(await confirm({ title: 'Remover mídia do projeto?', message: warning, confirmLabel: 'Remover', danger: true }))) return
    dispatch({ type: 'removeMedia', mediaId })
  }

  // Referências estáveis: sem isto o memo da Timeline não vale e ela redesenha a cada tick do cursor.
  const timelineMenuRef = useRef(openTimelineMenu)
  timelineMenuRef.current = openTimelineMenu
  const onTimelineMenu = useCallback((...args: Parameters<typeof openTimelineMenu>) => timelineMenuRef.current(...args), [])

  // Seleciona o clipe de texto recém-criado.
  const lastClipCount = useRef(project.clips.length)
  useEffect(() => {
    if (project.clips.length === lastClipCount.current + 1) {
      const last = project.clips[project.clips.length - 1]
      if (last.text) setSelection([last.id])
    }
    lastClipCount.current = project.clips.length
  }, [project.clips])

  // ---------- Arquivo ----------
  const dirty = savedProject !== project && (project.clips.length > 0 || Object.keys(project.media).length > 0)
  const projectName = filePath ? filePath.split(/[\\/]/).pop()!.replace(/\.edproj$/i, '') : 'Sem título'

  const save = useCallback(
    async (saveAs = false) => {
      try {
        const target = await window.api.saveProject(JSON.stringify(project, null, 2), saveAs ? null : filePath)
        if (target) {
          setFilePath(target)
          setSavedProject(project)
          void window.api.autosave(null)
          toast.success('Projeto salvo', { detail: target, duration: 2500 })
        }
      } catch (err) {
        toast.error('Não foi possível salvar o projeto', { detail: errorText(err) })
      }
    },
    [project, filePath, toast],
  )

  // Duplo clique em outro .edproj com o programa aberto: abre aqui (pergunta antes de descartar o atual).
  const openRecentRef = useRef<(path: string) => void>(() => {})
  useEffect(() => window.api.onOpenProject((p) => openRecentRef.current(p)), [])

  // Avisa o programa se há alterações não salvas (ele pergunta antes de fechar a janela).
  useEffect(() => {
    void window.api.setDirty(dirty).catch(() => undefined)
  }, [dirty])

  // O projeto normalizado só existe depois do `load`; marca-o como salvo nesse momento.
  const markSaved = useRef(false)
  useEffect(() => {
    if (markSaved.current) {
      markSaved.current = false
      setSavedProject(project)
    }
  }, [project])

  const loadProject = useCallback(
    (loaded: Project, path: string | null, saved: boolean) => {
      setPlaying(false)
      markSaved.current = saved
      dispatch({ type: 'load', project: loaded })
      setSelection([])
      setSelectedTrack(null)
      seek(0)
      setFilePath(path)
      setScreen('editor')
    },
    [dispatch, seek],
  )

  /** Confere o arquivo, abre o projeto e avisa de clipes descartados e de mídia que não está mais no disco. */
  const openJson = (json: string, path: string | null, saved: boolean) => {
    const { project: loaded, dropped } = parseProjectJson(json)
    loadProject(loaded, path, saved)
    if (dropped > 0) toast.warning(dropped === 1 ? 'Um clipe inválido foi descartado' : `${dropped} clipes inválidos foram descartados`, { detail: 'O arquivo do projeto tinha clipes sem trilha, sem mídia ou com tempos quebrados.' })
    const list = Object.values(loaded.media).filter((m) => m.path)
    void window.api
      .mediaExists(list.map((m) => m.path))
      .then((exists) => {
        const gone = list.filter((_, i) => !exists[i])
        setMissingMedia(new Set(gone.map((m) => m.id)))
        if (gone.length) toast.warning(gone.length === 1 ? 'Uma mídia não foi encontrada' : `${gone.length} mídias não foram encontradas`, { detail: `${gone.map((m) => m.name).join(', ')}. Clique com o botão direito na mídia e use “Localizar arquivo…”.`, duration: 9000 })
      })
      .catch(() => undefined)
  }

  /** Aponta uma mídia ausente para o arquivo escolhido pelo usuário. */
  const relinkMedia = async (mediaId: string) => {
    const old = project.media[mediaId]
    if (!old) return
    const [res] = await window.api.importMedia()
    if (!res) return
    if (!res.ok) {
      toast.error('Não foi possível usar esse arquivo', { detail: res.error })
      return
    }
    const fresh = res.media
    dispatch({ type: 'updateMedia', id: mediaId, patch: { ...fresh, proxy: null, beats: old.beats, key: old.key, cues: old.cues, credit: old.credit } })
    setMissingMedia((s) => {
      const next = new Set(s)
      next.delete(mediaId)
      return next
    })
    toast.success('Mídia localizada', { detail: res.media.name })
  }

  /** Pergunta antes de descartar alterações não salvas. */
  const canDiscard = useCallback(
    async () => !dirty || (await confirm({ title: 'Descartar alterações?', message: `As alterações em “${projectName}” ainda não foram salvas.`, confirmLabel: 'Descartar', danger: true })),
    [dirty, confirm, projectName],
  )

  /** A cópia de recuperação é a única do trabalho não salvo: nada a apaga sem perguntar. */
  const confirmDropRecovery = async () =>
    !recovery || (await confirm({ title: 'Descartar a cópia de recuperação?', message: 'É a única cópia do trabalho que não foi salvo. Ela será apagada.', confirmLabel: 'Descartar', danger: true }))
  const dropRecovery = () => {
    setRecovery(null)
    void window.api.autosave(null)
  }

  const open = async () => {
    if (!(await canDiscard()) || !(await confirmDropRecovery())) return
    const res = await window.api.openProject()
    if (!res) return
    try {
      openJson(res.json, res.filePath, true)
      if (recovery) dropRecovery()
    } catch (err) {
      toast.error('Não foi possível abrir o projeto', { detail: errorText(err) })
    }
  }

  const openRecent = async (path: string) => {
    if (!(await canDiscard()) || !(await confirmDropRecovery())) return
    try {
      const res = await window.api.openProjectPath(path)
      openJson(res.json, res.filePath, true)
      if (recovery) dropRecovery()
    } catch (err) {
      toast.error('Não foi possível abrir o projeto', { detail: errorText(err) })
    }
  }

  openRecentRef.current = (p) => void openRecent(p)

  const newFromTemplate = async (t: Template) => {
    if (!(await canDiscard()) || !(await confirmDropRecovery())) return
    loadProject(t.build(), null, true)
    dropRecovery()
  }

  // Início: projeto passado pelo sistema (duplo clique num .edproj) ou tela inicial.
  useEffect(() => {
    let alive = true
    void (async () => {
      const [initial, saved] = await Promise.all([window.api.initialProject(), window.api.readAutosave().catch(() => null)])
      if (!alive) return
      const tryOpen = (json: string, path: string | null, clean: boolean) => {
        try {
          openJson(json, path, clean)
          return true
        } catch (err) {
          toast.error('Não foi possível abrir o projeto', { detail: errorText(err) })
          return false
        }
      }
      const plan = startupPlan(initial, saved)
      if (initial && plan === 'open' && tryOpen(initial.json, initial.filePath, true)) return
      if (initial && saved && plan === 'ask') {
        const file = initial.filePath.split(/[\\/]/).pop()
        const when = new Date(saved.savedAt).toLocaleString('pt-BR')
        if (await confirm({ title: 'Recuperar o trabalho não salvo?', message: `Há uma cópia automática de ${when} que não foi salva. Recuperá-la em vez de abrir “${file}”?`, confirmLabel: 'Recuperar', cancelLabel: 'Abrir o arquivo' })) {
          if (tryOpen(saved.json, null, false)) return
        } else if (await confirm({ title: 'Descartar a cópia de recuperação?', message: `Para abrir “${file}” a cópia precisa ser apagada. Se preferir mantê-la, ela fica na tela inicial.`, confirmLabel: 'Descartar e abrir', cancelLabel: 'Manter a cópia', danger: true })) {
          if (tryOpen(initial.json, initial.filePath, true)) {
            void window.api.autosave(null)
            return
          }
        }
      }
      setRecovery(saved)
      setScreen('welcome')
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const recover = () => {
    if (!recovery) return
    try {
      openJson(recovery.json, null, false)
      toast.info('Projeto recuperado', { detail: 'Salve-o para não perder as alterações.' })
    } catch {
      toast.error('O arquivo de recuperação está corrompido')
    }
    setRecovery(null)
  }

  // Autosave.
  const latest = useRef({ project, dirty })
  latest.current = { project, dirty }
  const autosaveMs = (settings?.autosaveSeconds ?? 20) * 1000
  useEffect(() => {
    const id = setInterval(() => {
      if (latest.current.dirty) void window.api.autosave(JSON.stringify(latest.current.project))
    }, autosaveMs)
    return () => clearInterval(id)
  }, [autosaveMs])

  // Atualização automática: avisa quando a versão nova já foi baixada.
  useEffect(
    () =>
      window.api.onUpdateStatus((st) => {
        setUpdate(st)
        if (st.state === 'ready')
          toast.info(`Miszt Studio ${st.version} está pronto`, {
            detail: 'Reinicie para instalar a atualização (ou ela entra ao fechar o app).',
            duration: 20000,
            action: { label: 'Reiniciar agora', run: () => void window.api.installUpdate() },
          })
      }),
    [toast],
  )

  // ---------- Exportação ----------
  const [exportOpen, setExportOpen] = useState(false)
  const exportVideo = () => {
    if (duration <= 0) {
      toast.warning('Nada para exportar', { detail: 'Adicione clipes à timeline primeiro.' })
      return
    }
    setPlaying(false)
    setExportOpen(true)
  }

  const runExport = async (options: ExportOptions) => {
    setExportOpen(false)
    const payload: ExportPayload = { project, textImages: {}, colorMatrices: {}, textSequences: {}, options }
    const animated = project.clips.filter((c) => c.text && FRAME_ANIMATIONS.has(c.text.animation)).length
    if (animated > 3) toast.info('Preparando as legendas animadas…', { detail: `${animated} legendas; a janela continua livre.`, duration: 5000 })
    try {
      for (const c of project.clips) {
        if (c.text && FRAME_ANIMATIONS.has(c.text.animation)) payload.textSequences![c.id] = await renderTextSequence(c.text, project.width, project.height, c.duration, project.fps)
        else if (c.text) payload.textImages[c.id] = renderTextPng(c.text, project.width, project.height)
        else if (c.color.saturation !== 1 || c.color.hue !== 0 || c.color.sepia !== 0) payload.colorMatrices[c.id] = colorMatrix(c.color)
      }
    } catch (err) {
      toast.error('Não foi possível preparar o texto da exportação', { detail: errorText(err).slice(0, 300) })
      return
    }
    try {
      const job = await window.api.exportVideo(payload)
      if (job) toast.info('Exportação na fila', { detail: 'Pode continuar editando; o progresso aparece no canto da janela.', duration: 3500 })
    } catch (err) {
      toast.error('A exportação falhou', { detail: errorText(err).slice(0, 300) })
    }
  }

  // ---------- Teclado ----------
  // Um só ouvinte, que chama sempre a versão atual: uma lista de dependências incompleta deixava abrir/salvar desatualizados.
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  onKeyRef.current = (e: KeyboardEvent) => {
      if (screen !== 'editor' && screen !== 'dj') return
      if (dialog || stemsClip || document.querySelector('.modal')) return
      const combo = comboOf(e)
      const id = combo ? buildKeymap(shortcuts).get(combo) : undefined
      if (!combo || !id) return
      // No Modo DJ só salvar; vale mesmo com o foco num campo.
      if (screen === 'dj') {
        if (id !== 'save' && id !== 'saveAs') return
        e.preventDefault()
        if (!e.repeat) void save(id === 'saveAs')
        return
      }
      const el = e.target as HTMLElement
      if (controlOwnsKey({ tagName: el.tagName, type: (el as HTMLInputElement).type, role: el.getAttribute?.('role'), isContentEditable: el.isContentEditable }, combo)) return
      // Segurar a tecla só repete o que faz sentido repetir (desfazer, andar quadro a quadro); o resto (play, marcador, dividir…) age uma vez.
      if (e.repeat && !['undo', 'redo', 'frameBack', 'frameForward', 'secondBack', 'secondForward', 'back5'].includes(id)) return
      switch (id) {
        case 'undo':
          undo()
          break
        case 'redo':
          redo()
          break
        case 'history':
          setHistoryOpen((o) => !o)
          break
        case 'save':
          save()
          break
        case 'saveAs':
          save(true)
          break
        case 'open':
          open()
          break
        case 'import':
          importMedia()
          break
        case 'export':
          exportVideo()
          break
        case 'preferences':
          setPrefsOpen(true)
          break
        case 'copy':
          copySelection()
          break
        case 'cut':
          cut()
          break
        case 'paste':
          paste()
          break
        case 'duplicate':
          duplicate()
          break
        case 'selectAll':
          setSelection(project.clips.map((c) => c.id))
          break
        case 'play':
          togglePlay()
          break
        case 'split':
          split()
          break
        case 'text':
          addText()
          break
        case 'rippleDelete':
          rippleDelete()
          break
        case 'delete':
          removeSelected()
          break
        case 'marker':
          dispatch({ type: 'toggleMarker', t: clock.get() })
          break
        case 'pause':
          if (playing) togglePlay()
          break
        case 'forwardPlay':
          if (!playing) togglePlay()
          break
        case 'back5':
          seek(time - 5)
          break
        case 'prevMarker':
        case 'nextMarker': {
          const ts = (project.markers ?? []).map((m) => m.t)
          const target = id === 'prevMarker' ? [...ts].reverse().find((t) => t < time - 0.01) : ts.find((t) => t > time + 0.01)
          if (target !== undefined) seek(target)
          break
        }
        case 'home':
          seek(0)
          break
        case 'end':
          seek(duration)
          break
        case 'frameBack':
          seek(time - 1 / project.fps)
          break
        case 'frameForward':
          seek(time + 1 / project.fps)
          break
        case 'secondBack':
          seek(time - 1)
          break
        case 'secondForward':
          seek(time + 1)
          break
        case 'deselect':
          setSelection([])
          setSelectedTrack(null)
          setHistoryOpen(false)
          break
      }
      e.preventDefault()
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Mantém seleções coerentes com desfazer/refazer.
  useEffect(() => {
    // Devolve o mesmo array quando nada mudou: sem isto cada tick de arrasto causava um render extra do app inteiro.
    setSelection((sel) => {
      const kept = sel.filter((id) => project.clips.some((c) => c.id === id))
      return kept.length === sel.length ? sel : kept
    })
    setSelectedTrack((t) => (t && project.tracks.some((x) => x.id === t) ? t : null))
  }, [project.clips, project.tracks])

  useEffect(() => {
    document.title = screen === 'editor' || screen === 'dj' ? `${dirty ? '• ' : ''}${projectName} — Miszt Studio` : 'Miszt Studio'
  }, [screen, projectName, dirty])

  const selectClips = useCallback((ids: string[]) => {
    setSelection(ids)
    if (ids.length) setSelectedTrack(null)
  }, [])

  const [hasProject, setHasProject] = useState(false)
  useEffect(() => {
    if (screen === 'editor') setHasProject(true)
  }, [screen])

  const goHome = () => {
    setPlaying(false)
    setScreen('welcome')
  }

  const isWin = window.api.platform === 'win32'

  return (
    <div
      className={`app ${screen === 'welcome' || screen === 'loading' ? 'on-welcome' : ''} ${screen === 'dj' ? 'on-dj' : ''} ${isWin ? 'win' : ''}`}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && screen === 'editor' && e.preventDefault()}
      onDrop={async (e) => {
        if (!e.dataTransfer.files.length || screen !== 'editor') return
        e.preventDefault()
        addProbed(await window.api.probeFiles(Array.from(e.dataTransfer.files)))
      }}
    >
      <header className="titlebar">
        <div className="brand">
          <img src={logoUrl} alt="" />
          {screen === 'editor' || screen === 'dj' ? (
            <div className="project-title">
              <span className="project-name">{projectName}</span>
              <span className={`save-state ${dirty ? 'dirty' : ''}`}>{dirty ? 'Não salvo' : filePath ? 'Salvo' : ''}</span>
            </div>
          ) : (
            <span className="project-name">Miszt Studio</span>
          )}
        </div>
        {screen === 'editor' && (
          <>
            <div className="tool-group">
              <IconButton icon={Home} label="Início" onClick={goHome} />
              <IconButton icon={FolderOpen} label="Abrir projeto" shortcut={key('open')} onClick={open} />
              <IconButton icon={Save} label="Salvar" shortcut={key('save')} onClick={() => save()} />
              <IconButton icon={Settings} label="Preferências" shortcut={key('preferences')} onClick={() => setPrefsOpen(true)} />
            </div>
            <div className="tool-group">
              <IconButton icon={Undo2} label="Desfazer" shortcut={key('undo')} onClick={undo} disabled={!canUndo} />
              <IconButton icon={Redo2} label="Refazer" shortcut={key('redo')} onClick={redo} disabled={!canRedo} />
              <IconButton icon={HistoryIcon} label="Histórico" shortcut={key('history')} onClick={() => setHistoryOpen((o) => !o)} active={historyOpen} />
            </div>
            <div className="tool-group">
              <IconButton icon={Scissors} label="Dividir no cursor" shortcut={key('split')} onClick={split} />
              <IconButton icon={Trash2} label="Excluir seleção" shortcut={key('delete')} onClick={removeSelected} disabled={!selection.length} />
            </div>
            <div className="tool-group">
              <IconButton icon={Type} label="Texto" shortcut={key('text')} onClick={() => addText()} showLabel />
              <IconButton icon={Captions} label="Legendas" onClick={() => setDialog('captions')} showLabel />
              <IconButton icon={Mic} label="Gravar" onClick={() => { setPlaying(false); setRecordOpen(true) }} showLabel />
              <IconButton icon={MonitorPlay} label="Gravar tela" onClick={() => { setPlaying(false); setScreenOpen(true) }} />
              <IconButton icon={Radio} label="Microfone ao vivo (VRChat, Discord, lives)" onClick={() => setLiveOpen(true)} active={liveOn} />
            </div>
            <div className="segmented small mode-switch">
              <button className="active">
                <Film size={13} /> Editor
              </button>
              <button onClick={openDj}>
                <Disc3 size={13} /> DJ
              </button>
            </div>
            <div className="titlebar-drag" />
            <button className="btn primary export-btn" onClick={exportVideo} data-tip={key('export')}>
              <Upload size={15} strokeWidth={2.2} /> Exportar
            </button>
          </>
        )}
        {screen === 'dj' && (
          <>
            <div className="tool-group">
              <IconButton icon={Home} label="Início" onClick={goHome} />
              <IconButton icon={Save} label="Salvar" shortcut={key('save')} onClick={() => save()} />
            </div>
            <div className="segmented small mode-switch">
              <button onClick={backToEditor}>
                <Film size={13} /> Editor
              </button>
              <button className="active">
                <Disc3 size={13} /> DJ
              </button>
            </div>
            <div className="titlebar-drag" />
          </>
        )}
        {screen !== 'editor' && screen !== 'dj' && <div className="titlebar-drag" />}
        {liveOn && (
          <button className="live-pill" onClick={() => setLiveOpen(true)} data-tip="Microfone ao vivo ligado" data-tip-pos="bottom">
            <span className="rec-dot" /> AO VIVO
          </button>
        )}
        {screen !== 'editor' && <IconButton icon={Radio} label="Microfone ao vivo" onClick={() => setLiveOpen(true)} />}
        {screen !== 'editor' && <IconButton icon={Settings} label="Preferências" onClick={() => setPrefsOpen(true)} />}
        {isWin && <div className="window-controls-space" />}
      </header>

      {screen === 'welcome' && (
        <Welcome
          current={hasProject ? { name: projectName, dirty } : null}
          onResume={() => setScreen('editor')}
          recovery={recovery}
          onTemplate={newFromTemplate}
          onOpen={open}
          onOpenRecent={openRecent}
          onRecover={recover}
          onDiscardRecovery={async () => {
            if (await confirmDropRecovery()) dropRecovery()
          }}
        />
      )}

      {screen === 'dj' && djRef.current && <DjView mixer={djRef.current} project={project} dispatch={dispatch} library={djLibrary} onLibrary={setDjLibrary} />}

      {screen === 'editor' && (
        <>
          <main className="workspace">
            <MediaBin
              media={Object.values(project.media)}
              missing={missingMedia}
              proxyProgress={proxyProgress}
              onImport={importMedia}
              onAdd={(mediaId) => dispatch({ type: 'addClip', mediaId, start: time })}
              onRemove={(mediaId) => void removeMedia(mediaId)}
              onProxy={(mediaId) => requestProxy(project.media[mediaId])}
              onContextMenu={openMediaMenu}
              onImportLink={() => setLinkOpen(true)}
              onLibrary={() => setLibraryOpen(true)}
            />
            <Preview
              engine={engine}
              project={project}
              selected={selection.length === 1 ? project.clips.find((c) => c.id === selection[0]) : undefined}
              time={time}
              duration={duration}
              playing={playing}
              onToggle={togglePlay}
              onSeek={seek}
              onSelect={selectClips}
              dispatch={dispatch}
              checkpoint={checkpoint}
            />
            <Inspector
              project={project}
              selection={selection}
              selectedTrack={selectedTrack}
              time={time}
              engine={engine}
              dispatch={dispatch}
              checkpoint={checkpoint}
              onSeek={seek}
              onDetectBeats={detectBeatsFor}
              onAudioTool={(tool, clip) => (tool === 'vst' ? setVstClip(clip.id) : tool === 'custom' ? setCleanClip(clip.id) : void cleanVoice(clip, tool))}
              onVideoTool={(tool, clip) => (tool === 'freeze' ? void freezeFrame(clip) : tool === 'reverse' ? void reverseClip(clip) : setBgClip(clip.id))}
              onSeparate={(id) => {
                setPlaying(false)
                setStemsClip(id)
              }}
            />
          </main>

          <section className="bottom">
            <div className="bottom-bar">
              <Segmented
                value={bottom}
                onChange={setBottom}
                options={[
                  { value: 'timeline', label: 'Timeline', icon: Rows3 },
                  { value: 'mixer', label: 'Mixer', icon: SlidersVertical },
                ]}
              />
            </div>
            {bottom === 'timeline' ? (
              <Timeline
                project={project}
                zoom={zoom}
                selection={selection}
                selectedTrack={selectedTrack}
                onSelectTrack={setSelectedTrack}
                playing={playing}
                dispatch={dispatch}
                checkpoint={checkpoint}
                onSeek={seek}
                onSelect={selectClips}
                onZoom={setZoom}
                onContextMenu={onTimelineMenu}
              />
            ) : (
              <Mixer
                project={project}
                engine={engine}
                selectedTrack={selectedTrack}
                onSelectTrack={(id) => {
                  setSelection([])
                  setSelectedTrack(id)
                }}
                dispatch={dispatch}
                checkpoint={checkpoint}
              />
            )}
          </section>
        </>
      )}

      {stemsClip &&
        (() => {
          const clip = project.clips.find((c) => c.id === stemsClip)
          const media = clip?.mediaId ? project.media[clip.mediaId] : undefined
          if (!clip || !media) return null
          return (
            <StemsDialog
              clip={clip}
              media={media}
              onClose={() => setStemsClip(null)}
              onDone={(items, muteOriginal) => {
                dispatch({ type: 'addStems', sourceClipId: clip.id, items, muteOriginal })
                setStemsClip(null)
                setBottom('timeline')
                toast.success('Faixas separadas', { detail: items.map((i) => i.label).join(', ') })
              }}
            />
          )
        })()}

      {dialog === 'captions' && (
        <CaptionsDialog
          project={project}
          total={duration}
          onClose={() => setDialog(null)}
          onDone={(items, style) => {
            dispatch({ type: 'addTexts', trackName: 'Legendas', items, text: style })
            setDialog(null)
            toast.success('Legendas criadas', { detail: `${items.length} linhas na trilha “Legendas”.` })
          }}
        />
      )}

      {menu && <ContextMenu state={menu} onClose={closeMenu} />}

      {linkOpen && (
        <LinkImportDialog
          onClose={() => setLinkOpen(false)}
          onDone={(result) => {
            setLinkOpen(false)
            addProbed([result])
          }}
        />
      )}

      {bgClip &&
        (() => {
          const clip = project.clips.find((c) => c.id === bgClip)
          const media = clip?.mediaId ? project.media[clip.mediaId] : undefined
          if (!clip || !media) return null
          return (
            <BgRemoveDialog
              clip={clip}
              media={media}
              onClose={() => setBgClip(null)}
              onDone={(r) => {
                setBgClip(null)
                if (!r.ok) {
                  toast.error('Não foi possível remover o fundo', { detail: r.error })
                  return
                }
                dispatch({ type: 'replaceClipMedia', clipId: clip.id, media: { ...r.media, id: uid(), name: `${media.name} (sem fundo)` } })
                toast.success('Fundo removido', { detail: 'Coloque outra mídia na trilha de baixo para aparecer atrás.' })
              }}
            />
          )
        })()}

      {vstClip &&
        (() => {
          const clip = project.clips.find((c) => c.id === vstClip)
          const media = clip?.mediaId ? project.media[clip.mediaId] : undefined
          if (!clip || !media) return null
          return (
            <VstDialog
              clip={clip}
              media={media}
              onClose={() => setVstClip(null)}
              onDone={(r, name) => {
                setVstClip(null)
                if (applyProcessedAudio(clip, r, name)) toast.success(`Processado pelo ${name}`)
              }}
            />
          )
        })()}

      {recordOpen && (
        <RecordDialog
          at={time}
          otherRecording={() => !!djRef.current?.recording}
          onPlay={(on) => {
            if (on) setPlaying(true)
            else setPlaying(false)
          }}
          onClose={() => setRecordOpen(false)}
          onDone={(r, at) => {
            setRecordOpen(false)
            if (!r.ok) {
              toast.error('Não foi possível salvar a gravação', { detail: r.error })
              return
            }
            const media = { ...r.media, id: uid() }
            dispatch({ type: 'addMedia', media: [media] })
            const target = project.tracks.find((t) => t.id === selectedTrack && t.kind === 'audio')
            dispatch({ type: 'addClip', mediaId: media.id, start: at, trackId: target?.id })
            toast.success('Gravação adicionada', { detail: media.path })
          }}
        />
      )}

      {screenOpen && (
        <ScreenRecordDialog
          at={time}
          otherRecording={() => !!djRef.current?.recording}
          onClose={() => setScreenOpen(false)}
          onDone={(r, at) => {
            setScreenOpen(false)
            const parts = [r.video, r.system, r.mic]
            const failed = parts.find((x) => x && !x.ok)
            if (failed && !failed.ok) toast.error('Parte da gravação não pôde ser salva', { detail: failed.error })
            const ok = (x?: ProbeResult) => (x?.ok ? { ...x.media, id: uid() } : null)
            const video = ok(r.video)
            const audio = [
              { label: 'Áudio do sistema', media: ok(r.system) },
              { label: 'Microfone', media: ok(r.mic) },
            ].filter((a): a is { label: string; media: Media } => !!a.media)
            if (!video && !audio.length) return
            dispatch({ type: 'addRecording', start: at, video, audio })
            toast.success('Gravação de tela adicionada', { detail: r.dir, action: { label: 'Abrir pasta', run: () => window.api.showInFolder((video ?? audio[0].media).path) } })
          }}
        />
      )}

      {showIntro && <Intro onDone={() => setShowIntro(false)} />}

      {exportOpen && <ExportDialog project={project} duration={duration} name={projectName === 'Sem título' ? 'video' : projectName} onExport={runExport} onClose={() => setExportOpen(false)} />}

      <ExportQueue />
      {task && (
        <div role="status" className="toast info" style={{ position: 'fixed', top: 52, left: '50%', transform: 'translateX(-50%)', zIndex: 40, alignItems: 'center', animation: 'none' }}>
          <Loader2 size={16} className="spin" />
          <div className="toast-body">
            <strong>{task.canceled ? 'Cancelando…' : task.label}</strong>
          </div>
          <button className="btn small" onClick={cancelTask} disabled={task.canceled}>
            Cancelar
          </button>
        </div>
      )}
      {historyOpen && screen === 'editor' && (
        <HistoryPanel
          history={history}
          onJump={(i) => {
            setPlaying(false)
            jump(i)
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {cleanClip &&
        (() => {
          const clip = project.clips.find((c) => c.id === cleanClip)
          const media = clip?.mediaId ? project.media[clip.mediaId] : undefined
          if (!clip || !media) return null
          return (
            <CleanDialog
              clip={clip}
              media={media}
              time={time}
              onClose={() => setCleanClip(null)}
              onApply={(opts) => {
                setCleanClip(null)
                void cleanVoice(clip, opts)
              }}
            />
          )
        })()}
      {libraryOpen && (
        <LibraryDialog
          media={Object.values(project.media)}
          onClose={() => setLibraryOpen(false)}
          onAdd={(r, credit) => {
            if (!r.ok) {
              toast.error('Não foi possível importar', { detail: r.error })
              return
            }
            const existing = Object.values(project.media).find((m) => m.path === r.media.path)
            if (existing) {
              toast.info('Já está no projeto', { detail: existing.name })
              return
            }
            const m = { ...r.media, id: uid(), credit }
            dispatch({ type: 'addMedia', media: [m] })
            toast.success('Adicionado à mídia', { detail: credit.needsCredit ? `${m.name} · lembre de dar o crédito (aba Créditos)` : m.name })
          }}
        />
      )}
      {liveOpen && <LiveMicDialog live={live} onClose={() => setLiveOpen(false)} />}
      {prefsOpen && settings && <PreferencesDialog settings={settings} update={update} onChange={(p) => void changeSettings(p)} onClose={() => setPrefsOpen(false)} />}
    </div>
  )
}
