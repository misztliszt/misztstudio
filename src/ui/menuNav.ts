/**
 * Próximo item do menu conforme a tecla (setas dão a volta; Home/End vão às pontas), pulando os desabilitados.
 * `current` é -1 quando nenhum item está focado. Devolve null se a tecla não é de navegação ou não há o que focar.
 */
export function nextMenuIndex(key: string, current: number, enabled: boolean[]): number | null {
  const items = enabled.flatMap((on, i) => (on ? [i] : []))
  if (!items.length) return null
  if (key === 'Home') return items[0]
  if (key === 'End') return items[items.length - 1]
  if (key === 'ArrowDown') return items.find((i) => i > current) ?? items[0]
  if (key === 'ArrowUp') return [...items].reverse().find((i) => current < 0 || i < current) ?? items[items.length - 1]
  return null
}
