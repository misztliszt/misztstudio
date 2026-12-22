// Perguntas antes de fechar a janela. Sem estado guardado: cada tentativa de fechar pergunta de novo.

const ORDER = ['dirty', 'recording', 'exporting']

/**
 * @param {{ dirty: boolean, recording: boolean, exporting: boolean }} state o que está pendente
 * @param {(kind: 'dirty'|'recording'|'exporting') => boolean} ask true = pode sair mesmo assim
 */
const confirmClose = (state, ask) => ORDER.every((kind) => !state[kind] || ask(kind))

module.exports = { confirmClose }
