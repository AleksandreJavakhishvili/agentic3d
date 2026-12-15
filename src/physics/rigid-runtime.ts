type Native = {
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
export function wasmNormal(module: WebAssembly.Module) {
  const { memory, packet_v1, normal_v1 } = new WebAssembly.Instance(module).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof packet_v1 !== 'function' ||
    typeof normal_v1 !== 'function'
  )
    throw Error('Missing Rust normal ABI v1')
  return (packet: Float64Array, refine: boolean) => {
    const ptr = packet_v1(packet.length)
    if (!ptr) throw Error('Invalid constraint dimensions')
    new Float64Array(memory.buffer, ptr, packet.length).set(packet)
    const result = normal_v1(Number(refine))
    if (result >= 0) {
      const start = packet.length - 2 * packet[0]
      packet.set(new Float64Array(memory.buffer, ptr + start * 8, packet.length - start), start)
    }
    return result as number
  }
}
let solver: ReturnType<typeof wasmNormal> | undefined
export function solveNormal(packet: Float64Array, refine: boolean) {
  const module = embeddedRigid()
  solver ??= module ? wasmNormal(module) : nativeRigid().normal_v1
  return solver(packet, refine)
}
