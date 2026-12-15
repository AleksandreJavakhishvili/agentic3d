import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { root } from '../workspace.js'
const target = join(root, 'portable', 'target')
export const native = join(
  target,
  'release',
  'agentic3d-core' + (process.platform === 'win32' ? '.exe' : ''),
)
const wasmDir = join(target, 'wasm32-unknown-unknown', 'release')
export const wasmFile = join(wasmDir, 'agentic3d_core.wasm')
export const detailWasmFile = join(wasmDir, 'examples', 'agentic3d_detail.wasm')
export const rigidWasmFile = join(wasmDir, 'agentic3d_rigid.wasm')

export async function rigidDefines(nativeOnly: boolean, wasm: 'rigid' | 'detail' | 'none' = 'rigid') {
  const file = wasm === 'detail' ? detailWasmFile : rigidWasmFile
  return {
    __AGENTIC3D_NATIVE_ONLY__: JSON.stringify(nativeOnly),
    __AGENTIC3D_RIGID_WASM__: JSON.stringify(wasm !== 'none' ? await readFile(file, 'base64') : ''),
  }
}
