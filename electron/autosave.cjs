// Cópia de recuperação. O conteúdo vem da interface (não confiável): ao lado dele o processo principal
// anota quais mídias já estavam liberadas, e na recuperação só essas voltam a ser liberadas.

const fs = require('node:fs')
const { writeFileAtomic } = require('./fsutil.cjs')

const sidecar = (file) => `${file}.liberados.json`

/** Grava (ou apaga, com `json` nulo) a cópia de recuperação. */
function writeAutosave(file, json, allow) {
  if (json === null) {
    fs.rmSync(file, { force: true })
    fs.rmSync(sidecar(file), { force: true })
    return
  }
  if (typeof json !== 'string') throw new Error('Projeto inválido')
  writeFileAtomic(sidecar(file), JSON.stringify(allow.referenced(json).filter((p) => allow.has(p))))
  writeFileAtomic(file, json)
}

/** Devolve { json, savedAt } ou null. */
function readAutosave(file, allow) {
  if (!fs.existsSync(file)) return null
  const json = fs.readFileSync(file, 'utf8')
  // Sem anotação, nada é liberado.
  for (const p of autosavePaths(file)) allow.add(p)
  return { json, savedAt: fs.statSync(file).mtimeMs }
}

/** Mídias que a cópia de recuperação tinha liberadas. */
function autosavePaths(file) {
  try {
    const list = JSON.parse(fs.readFileSync(sidecar(file), 'utf8'))
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : []
  } catch {
    return []
  }
}

module.exports = { writeAutosave, readAutosave, autosavePaths }
