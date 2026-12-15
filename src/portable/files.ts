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
