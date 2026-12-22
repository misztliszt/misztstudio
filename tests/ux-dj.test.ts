import { describe, expect, it } from 'vitest'
import { dialogRole, initialDialogButton } from '../src/ui/focus'
import { nextMenuIndex } from '../src/ui/menuNav'
import { canRestoreHotcue, isStemsCanceled } from '../src/components/dj/djLogic'

describe('diálogos', () => {
  it('preserva alertdialog e usa dialog nos demais', () => {
    expect(dialogRole('alertdialog')).toBe('alertdialog')
    expect(dialogRole(null)).toBe('dialog')
    expect(dialogRole('dialog')).toBe('dialog')
  })
  it('confirmação perigosa abre com o foco em Cancelar', () => {
    expect(initialDialogButton('confirm', true)).toBe('cancel')
    expect(initialDialogButton('confirm', false)).toBe('confirm')
    expect(initialDialogButton('alert', true)).toBe('confirm') // aviso não tem Cancelar
  })
})

describe('navegação do menu de contexto', () => {
  const on = [true, false, true, true] // o segundo item está desabilitado
  it('setas pulam desabilitados e dão a volta', () => {
    expect(nextMenuIndex('ArrowDown', 0, on)).toBe(2)
    expect(nextMenuIndex('ArrowDown', 3, on)).toBe(0)
    expect(nextMenuIndex('ArrowUp', 2, on)).toBe(0)
    expect(nextMenuIndex('ArrowUp', 0, on)).toBe(3)
  })
  it('sem item focado, começa numa das pontas', () => {
    expect(nextMenuIndex('ArrowDown', -1, on)).toBe(0)
    expect(nextMenuIndex('ArrowUp', -1, on)).toBe(3)
  })
  it('Home e End', () => {
    expect(nextMenuIndex('Home', 3, [false, true, true])).toBe(1)
    expect(nextMenuIndex('End', 0, [true, true, false])).toBe(1)
  })
  it('outras teclas e menu sem item habilitado', () => {
    expect(nextMenuIndex('a', 0, on)).toBeNull()
    expect(nextMenuIndex('ArrowDown', -1, [false, false])).toBeNull()
    expect(nextMenuIndex('Home', -1, [])).toBeNull()
  })
})

describe('modo DJ', () => {
  const cue = { time: 3, name: '', color: '#fff' }
  it('desfaz o hot cue só na mesma faixa e com o pad ainda vazio', () => {
    expect(canRestoreHotcue('a', 'a', null)).toBe(true)
    expect(canRestoreHotcue('a', 'b', null)).toBe(false)
    expect(canRestoreHotcue('a', undefined, null)).toBe(false)
    expect(canRestoreHotcue('a', 'a', cue)).toBe(false) // o pad já foi marcado de novo
  })
  it('reconhece o cancelamento vindo do processo principal', () => {
    expect(isStemsCanceled(new Error("Error invoking remote method 'stems:separate': Error: Cancelado"))).toBe(true)
    expect(isStemsCanceled(new Error('Cancelado'))).toBe(true)
    expect(isStemsCanceled(new Error('CUDA out of memory'))).toBe(false)
  })
})
