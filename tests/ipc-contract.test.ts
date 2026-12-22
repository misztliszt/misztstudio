// Contrato entre o preload, o processo principal e os tipos da interface: canal ou método sem par só
// apareceria em tempo de execução ("No handler registered", "api.x is not a function").
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'

const root = path.resolve(__dirname, '..')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const sorted = (values: Iterable<string>) => [...new Set(values)].sort()

/** Executa o preload com um `electron` falso e anota o que cada método expõe e chama. */
function loadPreload() {
  const invoked: string[] = []
  const listened: string[] = []
  const removed: string[] = []
  let api: Record<string, unknown> = {}
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, value: Record<string, unknown>) => name === 'api' && (api = value) },
    ipcRenderer: {
      invoke: async (channel: string) => void invoked.push(channel),
      on: (channel: string) => void listened.push(channel),
      removeListener: (channel: string) => void removed.push(channel),
    },
    webUtils: { getPathForFile: () => 'C:/x' },
  }
  vm.runInNewContext(read('electron/preload.cjs'), { require: () => electron, process })
  for (const [name, value] of Object.entries(api)) {
    if (typeof value !== 'function') continue
    if (name.startsWith('on')) (value(() => {}) as () => void)()
    else value([])
  }
  return { api, invoked: sorted(invoked), listened: sorted(listened), removed: sorted(removed) }
}

/** Fontes do processo principal (o preload fica de fora). */
const mainSources = fs
  .readdirSync(path.join(root, 'electron'))
  .filter((f) => f.endsWith('.cjs') && f !== 'preload.cjs')
  .map((f) => read(`electron/${f}`))
  .join('\n')

const matches = (re: RegExp) => [...mainSources.matchAll(re)].map((m) => m[1])
const handled = matches(/ipcMain\.handle\(\s*'([^']+)'/g)
const sent = matches(/(?:sendUi|webContents\.send)\(\s*'([^']+)'/g)

/** Membros de `Window['api']` declarados em src/types.ts. */
function declaredApi() {
  const source = ts.createSourceFile('types.ts', read('src/types.ts'), ts.ScriptTarget.Latest, true)
  const names: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'Window') {
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name.getText() === 'api' && member.type && ts.isTypeLiteralNode(member.type)) {
          names.push(...member.type.members.map((m) => m.name!.getText()))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return names
}

describe('contrato de IPC', () => {
  const preload = loadPreload()

  it('todo ipcRenderer.invoke do preload tem um ipcMain.handle, e vice-versa', () => {
    expect(preload.invoked.length).toBeGreaterThan(50)
    expect(preload.invoked).toEqual(sorted(handled))
  })

  it('nenhum canal é registrado duas vezes (o Electron lançaria na inicialização)', () => {
    expect(handled.filter((c, i) => handled.indexOf(c) !== i)).toEqual([])
  })

  it('todo ipcMain.handle usa um nome de canal literal (senão este teste não o enxerga)', () => {
    // A única chamada sem literal é a substituição de ipcMain.handle que confere a origem.
    expect(mainSources.match(/ipcMain\.handle\((?!\s*')/g) ?? []).toEqual([])
  })

  it('todo canal que o preload escuta é enviado pelo processo principal, e vice-versa', () => {
    expect(preload.listened).toEqual(sorted(sent))
  })

  it('cancelar a inscrição remove o listener do mesmo canal', () => {
    expect(preload.removed).toEqual(preload.listened)
  })

  it('os membros expostos pelo preload são os de Window.api em src/types.ts', () => {
    expect(sorted(Object.keys(preload.api))).toEqual(sorted(declaredApi()))
  })
})
