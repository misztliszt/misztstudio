import { useEffect, useRef, useState } from 'react'
import { CAPTION_LANGUAGES, CAPTION_MODELS, toCaptionItems, transcribe, wordsToCaptionItems, type CaptionItem } from '../captions'
import { TEXT_PRESETS } from '../text'
import type { Project, TextStyle } from '../types'

export function CaptionsDialog({ project, total, onDone, onClose }: { project: Project; total: number; onDone: (items: CaptionItem[], style: Partial<TextStyle>) => void; onClose: () => void }) {
  const [model, setModel] = useState(CAPTION_MODELS[0].id)
  const [language, setLanguage] = useState('portuguese')
  const [preset, setPreset] = useState('Legenda')
  const [karaoke, setKaraoke] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [download, setDownload] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const busy = status !== null && !error
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])

  const cancel = () => {
    running.current?.abort()
    setStatus(null)
    setDownload({})
  }

  const start = async () => {
    const ctl = new AbortController()
    running.current = ctl
    setError(null)
    setStatus('Preparando…')
    try {
      const chunks = await transcribe(
        project,
        model,
        language,
        (m) => {
          if (ctl.signal.aborted) return
          if (m.type === 'status') setStatus(m.text)
          else if (m.type === 'progress') setDownload((d) => ({ ...d, [m.file]: m.progress }))
        },
        karaoke,
        ctl.signal,
      )
      const items = karaoke ? wordsToCaptionItems(chunks, total) : toCaptionItems(chunks, total)
      if (!items.length) throw new Error('Nenhuma fala foi reconhecida.')
      const style = TEXT_PRESETS.find((p) => p.name === preset)?.style ?? {}
      onDone(items, karaoke ? { ...style, animation: 'karaoke', highlight: style.highlight ?? '#ffd84d' } : style)
    } catch (err) {
      if (ctl.signal.aborted) return
      setError(String(err instanceof Error ? err.message : err))
    }
  }

  const files = Object.entries(download).filter(([, v]) => v < 100)
  return (
    <div className="modal-backdrop">
      <div className="modal wide">
        <h2>Legendas automáticas</h2>
        <p className="hint left">O áudio da timeline é transcrito no seu computador com o Whisper. Na primeira vez o modelo é baixado do Hugging Face e fica guardado.</p>
        <div className="form-grid">
          <label>Modelo</label>
          <select value={model} onChange={(e) => setModel(e.target.value)} disabled={busy}>
            {CAPTION_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <label>Idioma</label>
          <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={busy}>
            {CAPTION_LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <label>Estilo</label>
          <select value={preset} onChange={(e) => setPreset(e.target.value)} disabled={busy}>
            {TEXT_PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={karaoke} disabled={busy} onChange={(e) => setKaraoke(e.target.checked)} />
          Destacar palavra a palavra (estilo karaokê)
        </label>
        {status && !error && (
          <div className="caption-status">
            <p>{status}</p>
            {files.map(([f, v]) => (
              <div key={f} className="download">
                <span className="ellipsis">{f}</span>
                <div className="progress">
                  <div style={{ width: `${v}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button className="btn" onClick={busy ? cancel : onClose}>
            {busy ? 'Cancelar' : 'Fechar'}
          </button>
          <button className="btn primary" onClick={start} disabled={busy}>
            Gerar legendas
          </button>
        </div>
      </div>
    </div>
  )
}
