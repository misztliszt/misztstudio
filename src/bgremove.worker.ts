/// <reference lib="webworker" />
// Máscara de pessoa/objeto principal por quadro com o MODNet (transformers.js), no próprio computador.
import { AutoModel, AutoProcessor, RawImage, env, type PreTrainedModel, type Processor } from '@huggingface/transformers'
// O runtime do ONNX vai junto com o app (servido por app://) em vez de vir de um CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'

env.allowLocalModels = false
env.useWasmCache = false // o cache do transformers.js não aceita o esquema app:
env.backends.onnx.wasm!.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href }

const MODEL = 'Xenova/modnet'
// Commit fixo no Hugging Face: o app só baixa arquivos dessa versão.
const REVISION = 'fa2fa546052fba4c08921230a26cc69a333fca12'

export type BgWorkerIn = { type: 'load' } | { type: 'frame'; index: number; rgb: Uint8Array; width: number; height: number }
export type BgWorkerOut =
  | { type: 'status'; text: string }
  | { type: 'progress'; file: string; progress: number }
  | { type: 'ready'; device: string }
  | { type: 'mask'; index: number; mask: Uint8Array }
  | { type: 'error'; message: string }

const post = (m: BgWorkerOut, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer)

let model: PreTrainedModel | null = null
let processor: Processor | null = null

// Precisa ser consultado antes: depois de uma sessão WebGPU falhar, o transformers.js não consegue mais abrir nenhuma
// (nem na CPU) no mesmo worker.
async function hasGpu() {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  return Boolean(await gpu?.requestAdapter().catch(() => null))
}

async function load() {
  const progress_callback = (p: { status: string; file?: string; progress?: number }) => {
    if (p.status === 'progress' && p.file) post({ type: 'progress', file: p.file, progress: p.progress ?? 0 })
  }
  let device = 'webgpu'
  try {
    if (!(await hasGpu())) throw new Error('sem GPU')
    post({ type: 'status', text: 'Carregando o modelo de recorte (GPU)…' })
    model = await AutoModel.from_pretrained(MODEL, { revision: REVISION, device: 'webgpu', dtype: 'fp32', progress_callback })
  } catch {
    device = 'wasm'
    post({ type: 'status', text: 'GPU indisponível, usando a CPU (mais lento)…' })
    model = await AutoModel.from_pretrained(MODEL, { revision: REVISION, device: 'wasm', dtype: 'fp32', progress_callback })
  }
  processor = await AutoProcessor.from_pretrained(MODEL, { revision: REVISION })
  post({ type: 'ready', device })
}

self.onmessage = async (e: MessageEvent<BgWorkerIn>) => {
  try {
    if (e.data.type === 'load') await load()
    else if (e.data.type === 'frame') {
      const { index, rgb, width, height } = e.data
      const image = new RawImage(rgb, width, height, 3)
      const { pixel_values } = await processor!(image)
      const { output } = await model!({ input: pixel_values })
      const maskImage = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(width, height)
      const mask = new Uint8Array(maskImage.data.buffer.slice(0) as ArrayBuffer, 0, width * height)
      post({ type: 'mask', index, mask }, [mask.buffer])
    }
  } catch (err) {
    post({ type: 'error', message: String(err instanceof Error ? err.message : err) })
  }
}
