// Caminho completo de programas do sistema. Chamar só pelo nome deixaria o Windows procurar também
// na pasta atual, onde um arquivo plantado com o mesmo nome seria executado.

const fs = require('node:fs')
const path = require('node:path')

const isWin = process.platform === 'win32'

/** Programa de System32 (taskkill.exe, nvidia-smi.exe…). */
function systemBin(name) {
  return isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name) : name.replace(/\.exe$/, '')
}

// lstat: os atalhos da Microsoft Store (python.exe em WindowsApps) não respondem ao stat.
function isFile(p) {
  try {
    return !fs.lstatSync(p).isDirectory()
  } catch {
    return false
  }
}

/** Procura um executável só nas pastas absolutas do PATH; null se não houver. */
function findOnPath(name, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter)
  for (const dir of dirs) {
    const clean = dir.replace(/^"|"$/g, '')
    if (!path.isAbsolute(clean)) continue
    const full = path.join(clean, isWin ? `${name}.exe` : name)
    if (isFile(full)) return full
  }
  return null
}

module.exports = { systemBin, findOnPath }
