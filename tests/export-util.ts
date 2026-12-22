// Apoio dos testes de exportação (FFmpeg de verdade).
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportOptions, Project } from '../src/types'

const require = createRequire(import.meta.url)
const { prepareExport } = require('../electron/export.cjs')
export const FFMPEG: string = require('ffmpeg-static')
export const FFPROBE: string = require('ffprobe-static').path

export const tempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

/**
 * Roda um programa sem bloquear o worker do Vitest: com `spawnSync`, um FFmpeg demorado impede o
 * worker de responder ao processo principal e a suíte sai com "Timeout calling onTaskUpdate".
 */
export function execute(bin: string, args: string[]) {
  return new Promise<{ status: number | null; signal: NodeJS.Signals | null; stdout: Buffer; stderr: string; error?: Error }>((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let error: Error | undefined
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', (e) => (error = e))
    child.on('close', (status, signal) => resolve({ status, signal, error, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }))
  })
}

export async function ffmpeg(args: string[]) {
  const r = await execute(FFMPEG, ['-y', '-hide_banner', ...args])
  if (r.status !== 0) throw new Error(`ffmpeg saiu com ${r.status ?? r.signal ?? r.error?.message}: ${String(r.stderr).slice(-600)}`)
  return r.stderr
}

export const options: ExportOptions = { format: 'mp4', codec: 'h264', resolution: 0, fps: 0, quality: 'small', normalize: false, fileName: 'x' }

/** Exporta de verdade e devolve os argumentos de cada chamada do FFmpeg (a última é a final). */
export async function render(project: Project, out: string, extra: Record<string, unknown> = {}, opts: Partial<ExportOptions> = {}) {
  const calls: string[][] = []
  const run = async (a: string[]) => {
    calls.push(a)
    await ffmpeg(a)
  }
  const { args } = await prepareExport({ project, textImages: {}, colorMatrices: {}, ...extra, options: { ...options, ...opts } }, out, { workDir: out + '.work', runFfmpeg: async (a: string[]) => run(a) })
  await run(args)
  return calls
}

/** Quadro RGB no instante `t`. */
export async function frame(file: string, t: number) {
  const r = await execute(FFMPEG, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  if (r.status !== 0 || !r.stdout.length) throw new Error(`não foi possível ler o quadro ${t} de ${file}: ${r.stderr}`)
  return r.stdout
}

export async function pixel(file: string, t: number, x: number, y: number, width: number) {
  const f = await frame(file, t)
  const o = (y * width + x) * 3
  return [f[o], f[o + 1], f[o + 2]]
}

/** Volume RMS (dBFS) de um trecho, com filtro opcional antes da medida. */
export async function rmsDb(file: string, from: number, to: number, filter = 'anull') {
  const log = await ffmpeg(['-ss', String(from), '-to', String(to), '-i', file, '-af', `${filter},volumedetect`, '-f', 'null', '-'])
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(log)![1])
}
