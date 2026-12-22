/** Papel do diálogo: quem já é `alertdialog` (confirmações e avisos) continua sendo. */
export const dialogRole = (current: string | null) => (current === 'alertdialog' ? 'alertdialog' : 'dialog')

/** Botão que recebe o foco ao abrir: numa confirmação perigosa, o Cancelar (Enter não destrói nada). */
export const initialDialogButton = (kind: 'confirm' | 'alert', danger?: boolean): 'cancel' | 'confirm' => (kind === 'confirm' && danger ? 'cancel' : 'confirm')
