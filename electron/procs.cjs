// Processos filhos (FFmpeg, yt-dlp, Python…): todos ficam registrados para serem encerrados junto com o programa
// e para o "Cancelar" matar também os processos netos (no Windows, kill() só mata o processo direto).

const { spawn: nodeSpawn, spawnSync } = require('node:child_process')
const { AsyncLocalStorage } = require('node:async_hooks')
const path = require('node:path')
const os = require('node:os')
const { systemBin } = require('./syspath.cjs')

const live = new Set()

// Tarefas canceláveis em andamento: todo processo criado dentro de runTask fica ligado a ela.
const context = new AsyncLocalStorage()
const tasks = new Set()

/** Executa `fn` como uma tarefa do tipo `kind`; se for cancelada, rejeita com "Cancelado". */
async function runTask(kind, fn) {
  const task = { kind, canceled: false, procs: new Set() }
  tasks.add(task)
  try {
    const result = await context.run(task, fn)
    if (task.canceled) throw new Error('Cancelado')
    return result
  } catch (err) {
    throw task.canceled ? new Error('Cancelado') : err
  } finally {
    tasks.delete(task)
  }
}

/** Mata os processos das tarefas daquele tipo (e os que elas ainda tentarem criar). */
function cancelTask(kind) {
  for (const task of tasks) {
    if (task.kind !== kind) continue
    task.canceled = true
    for (const proc of task.procs) killTree(proc)
  }
}

/** Sem pasta explícita, o processo roda na pasta do próprio executável (nunca na pasta atual do app). */
const defaultCwd = (bin) => (path.isAbsolute(bin) ? path.dirname(bin) : os.homedir())

/** Igual ao spawn do Node, mas registra o processo até ele terminar. */
function spawn(bin, args, opts) {
  const proc = nodeSpawn(bin, args, { cwd: defaultCwd(bin), ...opts })
  track(proc)
  return proc
}

/** Registra um processo já criado (ex.: o devolvido por execFile). */
function track(proc) {
  live.add(proc)
  const done = () => live.delete(proc)
  proc.once('close', done)
  proc.once('error', done)
  const task = context.getStore()
  if (task) {
    task.procs.add(proc)
    proc.once('close', () => task.procs.delete(proc))
    if (task.canceled) killTree(proc)
  }
  return proc
}

/** Encerra o processo e seus filhos. Sem `sync`, não bloqueia. */
function killTree(proc, { sync = false } = {}) {
  if (!proc || proc.exitCode !== null) return
  try {
    if (process.platform === 'win32' && proc.pid) {
      const args = ['/pid', String(proc.pid), '/T', '/F']
      if (sync) spawnSync(systemBin('taskkill.exe'), args, { windowsHide: true })
      else nodeSpawn(systemBin('taskkill.exe'), args, { windowsHide: true, stdio: 'ignore' }).on('error', () => proc.kill())
    } else proc.kill('SIGKILL')
  } catch {
    try {
      proc.kill()
    } catch {
      // já terminou
    }
  }
}

/** Ao sair do programa: nada de FFmpeg, yt-dlp ou Python órfão consumindo CPU, GPU e disco. */
function killAll() {
  for (const proc of live) killTree(proc, { sync: true })
  live.clear()
}

/**
 * Entrega a saída de um processo linha a linha, sem quebrar caracteres acentuados nem linhas
 * que chegam em pedaços. Devolve uma função para esvaziar o que sobrou ao terminar.
 */
function lineFeeder(onLine) {
  const rest = { out: '', err: '' }
  return {
    push(stream, text) {
      const parts = (rest[stream] + text).split(/\r\n|\r|\n/)
      rest[stream] = parts.pop()
      for (const line of parts) if (line.trim()) onLine(line, stream)
    },
    flush() {
      for (const stream of ['out', 'err']) {
        if (rest[stream].trim()) onLine(rest[stream], stream)
        rest[stream] = ''
      }
    },
  }
}

module.exports = { spawn, track, killTree, killAll, lineFeeder, runTask, cancelTask, defaultCwd, liveCount: () => live.size }
