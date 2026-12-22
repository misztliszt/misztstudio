import { afterAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExportJob, Project } from '../src/types'
import { clip, emptyProject, media } from './helpers'
import { execute } from './export-util'

const require = createRequire(import.meta.url)
const { ExportQueue } = require('../electron/exportqueue.cjs')
const FFMPEG: string = require('ffmpeg-static')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miszt-queue-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const made = await execute(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'a.mp4')])
if (made.status !== 0) throw new Error(`não foi possível criar o vídeo de teste: ${made.error?.message ?? made.stderr.slice(-400)}`)

function project(): Project {
  const p = emptyProject()
  return { ...p, width: 320, height: 180, fps: 30, media: { a: { ...media('a', 'video', 2), path: path.join(dir, 'a.mp4'), width: 320, height: 180 } }, clips: [clip({ id: 'c', mediaId: 'a', trackId: p.tracks[0].id, start: 0, duration: 2 })] }
}
const payload = () => ({ project: project(), textImages: {}, colorMatrices: {}, options: { format: 'mp4', codec: 'h264', resolution: 0, fps: 0, quality: 'small', normalize: false, fileName: 'x' } })

describe('fila de exportação', () => {
  it('exporta uma por vez, na ordem, e permite cancelar a que está esperando', async () => {
    const snapshots: ExportJob[][] = []
    let resolveDone: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    const q = new ExportQueue(FFMPEG, (jobs: ExportJob[]) => {
      snapshots.push(jobs)
      if (jobs.every((j) => j.state !== 'queued' && j.state !== 'running')) resolveDone()
    })
    const a = q.add(payload(), path.join(dir, 'a-out.mp4'))
    const b = q.add(payload(), path.join(dir, 'b-out.mp4'))
    const c = q.add(payload(), path.join(dir, 'c-out.mp4'))
    // Enquanto a primeira roda, as outras esperam.
    expect(q.list().filter((j: ExportJob) => j.state === 'running')).toHaveLength(1)
    q.cancel(b)
    await done
    const final = Object.fromEntries(q.list().map((j: ExportJob) => [j.id, j.state]))
    expect(final[a]).toBe('done')
    expect(final[b]).toBe('canceled')
    expect(final[c]).toBe('done')
    expect(fs.existsSync(path.join(dir, 'a-out.mp4'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'b-out.mp4'))).toBe(false)
    // Nunca houve duas exportações rodando ao mesmo tempo.
    expect(snapshots.every((s) => s.filter((j) => j.state === 'running').length <= 1)).toBe(true)
    q.clear()
    expect(q.list()).toHaveLength(0)
  })

  it('cancelar a exportação em andamento apaga o arquivo incompleto', async () => {
    // Timeline longa (30 clipes de 2 s) para o cancelamento acontecer no meio da gravação.
    const long = payload()
    const [c] = long.project.clips
    long.project.clips = Array.from({ length: 30 }, (_, i) => ({ ...c, id: `c${i}`, start: i * 2 }))
    long.options = { ...long.options, quality: 'max' }
    const out = path.join(dir, 'cancel.mp4')
    let resolveDone: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    let progressAtCancel = 0
    let partialExisted = false
    const q = new ExportQueue(FFMPEG, (jobs: ExportJob[]) => {
      const [job] = jobs
      if (job.state === 'running' && job.progress > 0 && !progressAtCancel) {
        progressAtCancel = job.progress
        partialExisted = fs.existsSync(path.join(dir, '.cancel.parcial.mp4'))
        q.cancel(job.id)
      }
      if (job.state === 'canceled' && job.finishedAt) resolveDone()
      if (job.state === 'done' || job.state === 'error') resolveDone()
    })
    q.add(long, out)
    await done
    expect(progressAtCancel).toBeGreaterThan(0)
    expect(progressAtCancel).toBeLessThan(1)
    expect(partialExisted).toBe(true)
    expect(q.list()[0].state).toBe('canceled')
    expect(fs.existsSync(out)).toBe(false)
    expect(fs.readdirSync(dir).filter((f) => f.includes('.parcial'))).toHaveLength(0)
  }, 120000)

  it('se o destino não puder ser substituído, o arquivo pronto é guardado com outro nome', async () => {
    // Uma pasta com o nome do destino faz o rename falhar, como um arquivo aberto em outro programa.
    const out = path.join(dir, 'ocupado.mp4')
    fs.mkdirSync(out)
    fs.writeFileSync(path.join(out, 'conteudo.txt'), 'não apagar')
    fs.writeFileSync(path.join(dir, 'ocupado (recuperado).mp4'), 'anterior')
    let resolveDone: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    const q = new ExportQueue(FFMPEG, (jobs: ExportJob[]) => jobs[0].finishedAt && resolveDone())
    q.add(payload(), out)
    await done
    const [job] = q.list()
    const saved = path.join(dir, 'ocupado (recuperado 2).mp4')
    expect(job.state).toBe('done')
    expect(job.outPath).toBe(saved)
    expect(job.name).toBe('ocupado (recuperado 2).mp4')
    expect(job.error).toContain(saved)
    expect(fs.statSync(saved).size).toBeGreaterThan(1000)
    expect(fs.readFileSync(path.join(dir, 'ocupado (recuperado).mp4'), 'utf8')).toBe('anterior')
    expect(fs.readFileSync(path.join(out, 'conteudo.txt'), 'utf8')).toBe('não apagar')
    expect(fs.readdirSync(dir).filter((f) => f.includes('.parcial'))).toHaveLength(0)
  }, 60000)
})
