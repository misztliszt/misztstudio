import { afterEach, describe, expect, it, vi } from 'vitest'
import { clipChanged, controlOwnsKey, createLock, isCanceled, mediaRemovalWarning, startupPlan, trackJob } from '../src/guards'
import { transcribe } from '../src/captions'
import type { Clip, Project } from '../src/types'

const clip = { id: 'c', mediaId: 'm', in: 1, duration: 5, speed: 1, start: 0 } as Clip

describe('clipe alterado durante o processamento', () => {
  it('detecta remoção, corte, velocidade e troca de mídia', () => {
    expect(clipChanged(clip, undefined)).toBe(true)
    expect(clipChanged(clip, { ...clip, in: 2 })).toBe(true)
    expect(clipChanged(clip, { ...clip, duration: 4 })).toBe(true)
    expect(clipChanged(clip, { ...clip, speed: 2 })).toBe(true)
    expect(clipChanged(clip, { ...clip, mediaId: 'x' })).toBe(true)
    expect(clipChanged(clip, { ...clip, audioDetached: true })).toBe(true)
  })
  it('mover ou mudar volume não invalida o resultado', () => {
    expect(clipChanged(clip, { ...clip, start: 9, volume: 0.5 } as Clip)).toBe(false)
  })
  it('reconhece o cancelamento', () => {
    expect(isCanceled(new Error('Tarefa cancelada'))).toBe(true)
    expect(isCanceled('Cancelado pelo usuário')).toBe(true)
    expect(isCanceled(new Error('FFmpeg falhou'))).toBe(false)
  })
})

describe('teclas que pertencem ao controle focado', () => {
  const range = { tagName: 'INPUT', type: 'range' }
  const check = { tagName: 'INPUT', type: 'checkbox', role: 'switch' }
  const button = { tagName: 'BUTTON' }
  it('setas, Home e End ficam com o range', () => {
    for (const k of ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Home', 'End']) expect(controlOwnsKey(range, k)).toBe(true)
    expect(controlOwnsKey(range, 'Space')).toBe(false)
    expect(controlOwnsKey(range, 'Ctrl+Z')).toBe(false)
  })
  it('Espaço fica com botão, checkbox e switch', () => {
    for (const el of [button, check, { tagName: 'DIV', role: 'button' }, { tagName: 'DIV', role: 'switch' }]) expect(controlOwnsKey(el, 'Space')).toBe(true)
    expect(controlOwnsKey(button, 'Ctrl+S')).toBe(false)
    expect(controlOwnsKey(button, 'ArrowLeft')).toBe(false)
  })
  it('botão giratório (slider) usa as setas', () => {
    expect(controlOwnsKey({ tagName: 'DIV', role: 'slider' }, 'ArrowUp')).toBe(true)
  })
  it('campos de texto e listas ficam com todas as teclas; o resto não fica com nenhuma', () => {
    for (const el of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'INPUT', type: 'number' }, { tagName: 'SELECT' }, { tagName: 'TEXTAREA' }]) expect(controlOwnsKey(el, 'Ctrl+S')).toBe(true)
    expect(controlOwnsKey({ tagName: 'DIV' }, 'Space')).toBe(false)
  })
})

describe('recuperação automática na abertura', () => {
  const file = { filePath: 'a.edproj', json: '{"a": 1}' }
  const save = { json: '{"a":2}' }
  it('pergunta quando há cópia e um arquivo foi aberto de fora', () => {
    expect(startupPlan(file, save)).toBe('ask')
  })
  it('sem cópia abre o arquivo; cópia igual ao arquivo não pergunta', () => {
    expect(startupPlan(file, null)).toBe('open')
    expect(startupPlan(file, { json: '{"a":1}' })).toBe('open')
  })
  it('sem arquivo vai para a tela inicial', () => {
    expect(startupPlan(null, save)).toBe('welcome')
    expect(startupPlan(null, null)).toBe('welcome')
  })
})

describe('remover mídia da lixeira', () => {
  const p = { media: { m: { id: 'm', name: 'voz.wav' } }, clips: [clip, { ...clip, id: 'd' }] } as unknown as Project
  it('avisa quantos clipes saem junto', () => {
    expect(mediaRemovalWarning(p, 'm')).toContain('2 clipes')
    expect(mediaRemovalWarning({ ...p, clips: [clip] }, 'm')).toContain('1 clipe ')
  })
  it('sem clipes não precisa confirmar', () => {
    expect(mediaRemovalWarning({ ...p, clips: [] }, 'm')).toBeNull()
  })
})

describe('trava contra duplo clique', () => {
  it('só entra um por vez', () => {
    const lock = createLock()
    expect(lock.acquire()).toBe(true)
    expect(lock.acquire()).toBe(false)
    lock.release()
    expect(lock.acquire()).toBe(true)
  })
})

describe('job do recorte de fundo', () => {
  it('cancelado antes de o job existir: cancela assim que ele nascer, uma vez só', async () => {
    const cancel = vi.fn()
    let born: (j: { id: string }) => void = () => {}
    const job = trackJob(new Promise<{ id: string }>((r) => (born = r)), cancel)
    job.abandon()
    job.abandon()
    born({ id: 'j1' })
    await job.ready
    expect(cancel.mock.calls).toEqual([['j1']])
  })
  it('cancelado depois de existir: cancela na hora', async () => {
    const cancel = vi.fn()
    const job = trackJob(Promise.resolve({ id: 'j2' }), cancel)
    await job.ready
    job.abandon()
    expect(cancel.mock.calls).toEqual([['j2']])
  })
  it('concluído não é cancelado depois', async () => {
    const cancel = vi.fn()
    const job = trackJob(Promise.resolve({ id: 'j3' }), cancel)
    await job.ready
    job.release()
    job.abandon()
    expect(cancel).not.toHaveBeenCalled()
  })
})

describe('cancelar legendas', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('encerra o worker e rejeita', async () => {
    const terminate = vi.fn()
    let posted: () => void = () => {}
    const started = new Promise<void>((r) => (posted = r))
    vi.stubGlobal('window', { api: { mixdown: async () => new ArrayBuffer(8) } })
    vi.stubGlobal(
      'Worker',
      class {
        terminate = terminate
        postMessage = () => posted()
      },
    )
    const ctl = new AbortController()
    const run = transcribe({} as Project, 'm', 'portuguese', () => {}, false, ctl.signal)
    await started
    ctl.abort()
    await expect(run).rejects.toThrow(/cancelad/)
    expect(terminate).toHaveBeenCalled()
  })
  it('cancelado durante a mixagem nem cria o worker', async () => {
    const created = vi.fn()
    vi.stubGlobal('window', { api: { mixdown: async () => new ArrayBuffer(8) } })
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          created()
        }
      },
    )
    const ctl = new AbortController()
    ctl.abort()
    await expect(transcribe({} as Project, 'm', 'portuguese', () => {}, false, ctl.signal)).rejects.toThrow(/cancelad/)
    expect(created).not.toHaveBeenCalled()
  })
})
