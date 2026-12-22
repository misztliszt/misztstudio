/** Regras puras de proteção contra perda de trabalho, repetição e teclas roubadas. */

import type { Clip, Project } from './types'

/** O clipe mudou (ou sumiu) enquanto era processado: o resultado não serve mais. */
export const clipChanged = (before: Clip, now: Clip | undefined) =>
  !now || now.in !== before.in || now.duration !== before.duration || (now.speed || 1) !== (before.speed || 1) || now.mediaId !== before.mediaId || !!now.audioDetached !== !!before.audioDetached

/** Erro vindo de um cancelamento pedido pelo usuário. */
export const isCanceled = (err: unknown) => /cancelad/i.test(String(err instanceof Error ? err.message : err))

export interface FocusedControl {
  tagName: string
  type?: string
  role?: string | null
  isContentEditable?: boolean
}

const ARROWS = /^(Shift\+)?(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/
const PRESS = /^(Shift\+)?(Space|Enter)$/

/** A tecla pertence ao controle focado? Então o atalho global não pode roubá-la. */
export function controlOwnsKey({ tagName, type = '', role, isContentEditable }: FocusedControl, combo: string) {
  if (isContentEditable || tagName === 'SELECT' || tagName === 'TEXTAREA') return true
  if (tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'color', 'button', 'submit'].includes(type)) return true
  if (type === 'range' || role === 'slider') return ARROWS.test(combo)
  if (type === 'radio') return ARROWS.test(combo) || PRESS.test(combo)
  const pressable = tagName === 'BUTTON' || tagName === 'SUMMARY' || tagName === 'INPUT' || role === 'button' || role === 'checkbox' || role === 'switch'
  return pressable && PRESS.test(combo)
}

const sameJson = (a: string, b: string) => {
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b))
  } catch {
    return false
  }
}

/** Na abertura: abrir o arquivo recebido, ir para a tela inicial ou perguntar sobre a cópia de recuperação. */
export function startupPlan(initial: { json: string } | null, autosave: { json: string } | null): 'open' | 'welcome' | 'ask' {
  if (!initial) return 'welcome'
  return autosave && !sameJson(initial.json, autosave.json) ? 'ask' : 'open'
}

/** Texto da confirmação ao remover uma mídia usada na timeline; null se nenhum clipe a usa. */
export function mediaRemovalWarning(project: Project, mediaId: string) {
  const n = project.clips.filter((c) => c.mediaId === mediaId).length
  if (!n) return null
  const name = project.media[mediaId]?.name ?? 'Esta mídia'
  return `“${name}” é usada em ${n === 1 ? '1 clipe da timeline, que também será removido' : `${n} clipes da timeline, que também serão removidos`}.`
}

/** Trava síncrona: o estado do React chega tarde demais para barrar um duplo clique. */
export function createLock() {
  let taken = false
  return {
    acquire: () => (taken ? false : (taken = true)),
    release: () => {
      taken = false
    },
  }
}

/**
 * Acompanha um job criado no processo principal para que ele nunca fique órfão:
 * `abandon` cancela na hora ou assim que o job nascer (uma vez só); `release` o dá por concluído.
 */
export function trackJob<T extends { id: string }>(created: Promise<T>, cancel: (id: string) => void) {
  let id: string | null = null
  let abandoned = false
  let done = false
  const drop = () => {
    if (!id || done) return
    done = true
    cancel(id)
  }
  const ready = created.then((job) => {
    id = job.id
    if (abandoned) drop()
    return job
  })
  return {
    ready,
    abandon: () => {
      abandoned = true
      drop()
    },
    release: () => {
      done = true
    },
  }
}
