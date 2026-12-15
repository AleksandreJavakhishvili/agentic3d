import type { Vector3 } from 'three'

type Collider = { enabled: boolean; position: Vector3; bound: number }
type Kernel = {
  input: () => Float64Array
  run: () => Uint32Array | undefined
}
type Native = { sweep_v1: (input: Float64Array, fixed: number, out: Uint32Array) => number }
declare const __AGENTIC3D_RIGID_WASM__: string

function checked(count: number, output: Uint32Array) {
  if (count === -1) return // Dense scene. Use the solver's direct traversal.
  if (count < 0) throw Error('Invalid Rust sweep input')
  return output
}

function nativeKernel(n: number, fixed: number): Kernel {
  const require = process.getBuiltinModule('node:module')!.createRequire(import.meta.url)
  const file = process.versions.electron
    ? process.resourcesPath + '/agentic3d_rigid.node'
    : '../../portable/target/release/agentic3d_rigid.node'
  let addon: Native
  try {
    addon = require(file)
  } catch (cause) {
    throw Error('Rust physics addon unavailable. Run npm run rigid:build for this host.', { cause })
  }
  const input = new Float64Array(n * 4)
  const out = new Uint32Array(1 + 33 * (n - fixed))
  return { input: () => input, run: () => checked(addon.sweep_v1(input, fixed, out), out) }
}

export function wasmKernel(module: WebAssembly.Module, n: number, fixed: number): Kernel {
  const { memory, input_v1, output_v1, sweep_v1 } = new WebAssembly.Instance(module).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof input_v1 !== 'function' ||
    typeof output_v1 !== 'function' ||
    typeof sweep_v1 !== 'function'
  )
    throw Error('Missing Rust sweep ABI v1')
  const input = input_v1(n),
    out = output_v1(n - fixed)
  if (!input || !out) throw Error('Invalid Rust sweep dimensions')
  // Sorting scratch storage may grow WASM memory and invalidate earlier views.
  return {
    input: () => new Float64Array(memory.buffer, input, 4 * n),
    run: () => checked(sweep_v1(fixed), new Uint32Array(memory.buffer, out, 1 + 33 * (n - fixed))),
  }
}

let embedded: WebAssembly.Module | undefined
export function makeSweep(fixed: Collider[], moving: Collider[], module?: WebAssembly.Module) {
  const n = fixed.length + moving.length
  if (moving.length < 16 || n < 64) return
  if (typeof __AGENTIC3D_RIGID_WASM__ !== 'undefined') {
    embedded ??= new WebAssembly.Module(
      Uint8Array.from(atob(__AGENTIC3D_RIGID_WASM__), (c) => c.charCodeAt(0)),
    )
    module = embedded
  }
  const kernel = module ? wasmKernel(module, n, fixed.length) : nativeKernel(n, fixed.length)
  const bodies = [...fixed, ...moving]
  function sweep() {
    const data = kernel.input()
    for (let i = 0; i < n; i++) {
      const b = bodies[i],
        j = i * 4
      data[j] = b.position.x
      data[j + 1] = b.position.y
      data[j + 2] = b.position.z
      data[j + 3] = b.enabled ? b.bound : -1
    }
    return kernel.run()
  }
  sweep.execution = module ? 'rust-wasm' : 'rust-node'
  return sweep
}
