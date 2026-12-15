import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { root } from '../workspace.js'
const target = join(root, 'portable', 'target')
export const native = join(
  target,
  'release',
  'agentic3d-core' + (process.platform === 'win32' ? '.exe' : ''),
)
export const wasmFile = join(target, 'wasm32-unknown-unknown', 'release', 'agentic3d_core.wasm')
export const rigidWasmFile = join(target, 'wasm32-unknown-unknown', 'release', 'agentic3d_rigid.wasm')

export async function rigidDefines(nativeOnly: boolean, includeWasm = true) {
  return {
    __AGENTIC3D_NATIVE_ONLY__: JSON.stringify(nativeOnly),
    __AGENTIC3D_RIGID_WASM__: JSON.stringify(includeWasm ? await readFile(rigidWasmFile, 'base64') : ''),
  }
}
