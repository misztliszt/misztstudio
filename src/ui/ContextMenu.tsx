import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { ChevronRight, type LucideProps } from 'lucide-react'
import { nextMenuIndex } from './menuNav'

export type MenuItem =
  | { separator: true }
  | {
      label: string
      icon?: ComponentType<LucideProps>
      shortcut?: string
      onClick?: () => void
      disabled?: boolean
      danger?: boolean
      checked?: boolean
      submenu?: MenuItem[]
    }

export interface MenuState {
  x: number
  y: number
  items: MenuItem[]
}

/** Itens clicáveis deste nível (sem os do submenu, que fica dentro do mesmo elemento). */
const ownItems = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLButtonElement>(':scope > .menu-item')]

/**
 * Menu de contexto flutuante; fecha ao clicar fora, Esc, Tab ou rolar.
 * Teclado: setas, Home e End percorrem; seta à direita/esquerda abre e fecha o submenu.
 */
export function ContextMenu({ state, onClose }: { state: MenuState; onClose: () => void }) {
  // Quem estava focado antes do menu (lido antes de o menu puxar o foco).
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(
    () => () => {
      // Devolve o foco só se ele se perdeu junto com o menu (não rouba de um diálogo ou campo aberto depois).
      const active = document.activeElement
      if ((!active || active === document.body || active.closest('.context-menu')) && opener?.isConnected) opener.focus({ preventScroll: true })
    },
    [opener],
  )
  useEffect(() => {
    const close = () => onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('wheel', close, { passive: true })
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('wheel', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])
  // A chave refaz o painel (e o foco inicial) quando outro menu abre por cima deste.
  return <MenuPanel key={`${state.x}:${state.y}`} items={state.items} x={state.x} y={state.y} onClose={onClose} autoFocus />
}

interface PanelProps {
  items: MenuItem[]
  x: number
  y: number
  onClose: () => void
  alignRightOf?: number
  /** Leva o foco ao primeiro item (menu principal, ou submenu aberto por clique/teclado). */
  autoFocus?: boolean
  /** Fecha este submenu e volta ao item que o abriu. */
  onBack?: () => void
}

function MenuPanel({ items, x, y, onClose, alignRightOf, autoFocus, onBack }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [open, setOpen] = useState<{ index: number; x: number; y: number; left: number; focus: boolean } | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!autoFocus || !el) return
    ;(ownItems(el).find((b) => !b.disabled) ?? el).focus({ preventScroll: true })
  }, [autoFocus])

  const openSub = (index: number, button: HTMLElement, focus: boolean) => {
    const r = button.getBoundingClientRect()
    setOpen({ index, x: r.right - 2, y: r.top - 5, left: r.left, focus })
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Nenhuma tecla usada no menu chega aos atalhos do editor (setas, Espaço, Delete…).
    e.stopPropagation()
    const buttons = ownItems(ref.current!)
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = nextMenuIndex(e.key, current, buttons.map((b) => !b.disabled))
    if (next !== null) {
      e.preventDefault()
      setOpen(null)
      buttons[next].focus()
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      if (buttons[current]?.getAttribute('aria-haspopup')) buttons[current].click()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      onBack?.()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }

  // Mantém o menu dentro da janela.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    let left = x
    let top = y
    if (left + r.width > window.innerWidth - 8) left = alignRightOf !== undefined ? alignRightOf - r.width : window.innerWidth - r.width - 8
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - r.height - 8)
    setPos({ left, top })
  }, [x, y, alignRightOf])

  return (
    <div ref={ref} className="context-menu" style={pos} tabIndex={-1} onKeyDown={onKeyDown} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) =>
        'separator' in item ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            className={`menu-item ${item.danger ? 'danger' : ''} ${open?.index === i ? 'open' : ''}`}
            disabled={item.disabled}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            aria-expanded={item.submenu ? open?.index === i : undefined}
            onMouseEnter={(e) => {
              if (item.submenu) openSub(i, e.currentTarget, false)
              else setOpen(null)
            }}
            onClick={(e) => {
              if (item.submenu) return openSub(i, e.currentTarget, true)
              item.onClick?.()
              onClose()
            }}
          >
            <span className="menu-icon">{item.checked ? <span className="menu-check">✓</span> : item.icon ? <item.icon size={14} strokeWidth={2} /> : null}</span>
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
            {item.submenu && <ChevronRight size={13} className="menu-arrow" />}
          </button>
        ),
      )}
      {open && (() => {
        const item = items[open.index]
        if (!('submenu' in item) || !item.submenu) return null
        const back = () => {
          ownItems(ref.current!)
            .find((b) => b.classList.contains('open'))
            ?.focus()
          setOpen(null)
        }
        return <MenuPanel key={`${open.index}:${open.focus}`} items={item.submenu} x={open.x} y={open.y} alignRightOf={open.left} onClose={onClose} autoFocus={open.focus} onBack={back} />
      })()}
    </div>
  )
}
