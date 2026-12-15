type Native = {
  relax_v1: (packet: Float64Array) => number
  friction_v1: (packet: Float64Array, refine: boolean) => number
  normal_v1: (packet: Float64Array, refine: boolean) => number
  sweep_v1: (input: Float64Array, fixed: number, out: Uint32Array) => number
}
declare const __AGENTIC3D_RIGID_WASM__: string

let loaded: Native | undefined
export function nativeRigid(): Native {
  if (loaded) return loaded
  const require = process.getBuiltinModule('node:module')!.createRequire(import.meta.url)
  const file = process.versions.electron
    ? process.resourcesPath + '/agentic3d_rigid.node'
    : '../../portable/target/release/agentic3d_rigid.node'

  try {
    return (loaded = require(file) as Native)
  } catch (cause) {
    throw Error('Rust physics addon unavailable. Run npm run rigid:build for this host.', { cause })
  }
}
let embedded: WebAssembly.Module | undefined

export function embeddedRigid() {
  if (typeof __AGENTIC3D_RIGID_WASM__ !== 'undefined') {
    embedded ??= new WebAssembly.Module(
      Uint8Array.from(atob(__AGENTIC3D_RIGID_WASM__), (c) => c.charCodeAt(0)),
    )
    return embedded
  }
}
function wasmSolver(module: WebAssembly.Module, name: 'normal_v1' | 'friction_v1' | 'relax_v1') {
  const { memory, packet_v1, [name]: solve } = new WebAssembly.Instance(module).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof packet_v1 !== 'function' ||
    typeof solve !== 'function'
  )
    throw Error('Missing Rust solver ABI ' + name)
  return (packet: Float64Array, refine: boolean) => {
    const ptr = packet_v1(packet.length)
    if (!ptr) throw Error('Invalid constraint dimensions')
    new Float64Array(memory.buffer, ptr, packet.length).set(packet)
    const result = solve(Number(refine))
    if (result >= 0) {
      const start =
        name === 'relax_v1'
          ? 5 + 66 * packet[0]
          : packet.length - (name === 'normal_v1' ? 2 : 1) * packet[0]
      packet.set(new Float64Array(memory.buffer, ptr + start * 8, packet.length - start), start)
    }
    return result as number
  }
}
export const wasmNormal = (module: WebAssembly.Module) => wasmSolver(module, 'normal_v1')
export const wasmFriction = (module: WebAssembly.Module) => wasmSolver(module, 'friction_v1')
let friction: ReturnType<typeof wasmFriction> | undefined
export function solveFriction(packet: Float64Array, refine: boolean) {
  const module = embeddedRigid()
  friction ??= module ? wasmFriction(module) : nativeRigid().friction_v1
  return friction(packet, refine)
}
let solver: ReturnType<typeof wasmNormal> | undefined
export function solveNormal(packet: Float64Array, refine: boolean) {
  const module = embeddedRigid()
  solver ??= module ? wasmNormal(module) : nativeRigid().normal_v1
  return solver(packet, refine)
}

export function relaxationKernel(module = embeddedRigid()) {
  if (!module) return nativeRigid().relax_v1
  const run = wasmSolver(module, 'relax_v1')
  return (packet: Float64Array) => run(packet, false)
}
