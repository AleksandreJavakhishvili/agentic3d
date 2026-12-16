type FixedKernel =
  | 'project_v1'
  | 'projection_v1'
  | 'projection_v2'
  | 'mount_v2'
  | 'mount_v1'
  | 'spring_v1'
  | 'point_response_v1'
  | 'point_friction_v1'
  | 'fibers_v1'
  | 'pairs_v1'
  | 'segment_arc_v1'
  | 'link_sweep_v1'
  | 'strand_v1'
  | 'sphere_v1'
  | 'motion_v1'
  | 'rolling_v3'
  | 'vehicle_v3'
  | 'crush_v1'
  | 'crush_body_v1'
  | 'crush_body_v2'
  | 'lattice_v1'
  | 'two_bone_v1'
  | 'swivel_v1'
  | 'chain_motion_v1'
  | 'skin_oriented_v1'
  | 'amplitude_v1'
  | 'resample_v1'
  | 'contact_fit_v1'
  | 'contact_swing_v1'
  | 'skin_world_v1'
  | 'self_contact_v1'
  | 'self_sweep_v1'
  | 'skin_v1'
  | 'visibility_v1'
  | 'screen_lod_v1'
  | 'grid_lod_v1'
  | 'mesh_extents_v1'
  | 'surface_gap_v1'
  | 'mesh_drift_v1'
  | 'trajectory_v1'
  | 'trajectory_v2'
  | 'trajectory_v3'
  | 'trajectory_v4'
  | 'morph_v1'
  | 'playback_v2'
  | 'compare_poses_v1'
  | 'pin_source_v1'
  | 'pin_intervals_v1'
  | 'gap_intervals_v1'
  | 'route_v1'
  | 'support_v1'
  | 'support_friction_v1'
  | 'support_margin_v1'
  | 'support_balance_v1'
  | 'support_motion_v1'
  | 'support_reaction_v1'
  | 'support_keys_v1'
  | 'skin_audit_v1'
  | 'loft_v1'
  | 'plate_v1'
  | 'geometry_v1'
  | 'groom_v1'
  | 'pair_reference_v1'
  | 'rolling_reference_v1'
  | 'ballistic_v1'
  | 'bounds_v1'
  | 'travel_v1'
  | 'schedule_v3'
  | 'schedule_v2'
  | 'path_v1'
  | 'cylinders_v1'
  | 'mesh_v2'
  | 'contacts_v3'
  | 'sheet_v1'
  | 'targets_v1'
  | 'earliest_v2'
  | 'crossing_v1'
  | 'boxes_v1'
type Native = Record<FixedKernel, (packet: Float64Array) => number> & {
  islands_v1: (packet: Float64Array) => number
  joint_v2: (packet: Float64Array) => number
  normal_v3: (packet: Float64Array) => number
  coupled_v2: (packet: Float64Array) => number
  coupled_v1: (packet: Float64Array) => number
  displace_v1: (packet: Float64Array) => number
  contact_frame_v2: (packet: Float64Array) => number
  contact_frame_v1: (packet: Float64Array) => number
  joint_v6: (packet: Float64Array) => number
  joint_v5: (packet: Float64Array) => number
  joint_v4: (packet: Float64Array) => number
  joint_v3: (packet: Float64Array) => number
  joint_v1: (packet: Float64Array) => number
  drive_v1: (packet: Float64Array) => number
  relax_v2: (packet: Float64Array) => number
  relax_v1: (packet: Float64Array) => number
  friction_v1: (packet: Float64Array, refine: boolean) => number
  normal_v2: (packet: Float64Array, refine: boolean) => number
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
export const motionLayout = { properties: 22, state: 26 } as const
const outputStart = {
  normal_v2: (p: Float64Array) => p.length - 2 * p[0],
  friction_v1: (p: Float64Array) => p.length - p[0],
  drive_v1: () => 5,
  motion_v1: (p: Float64Array) =>
    1 + ((p.length - 1) / (motionLayout.properties + motionLayout.state)) * motionLayout.properties,
  joint_v1: (p: Float64Array) => p[7],
}
function wasmBinding(
  module: WebAssembly.Module,
  name: keyof typeof outputStart | FixedKernel | VariableKernel,
) {
  const { memory, packet_v1, [name]: solve } = new WebAssembly.Instance(module).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof packet_v1 !== 'function' ||
    typeof solve !== 'function'
  )
    throw Error('Missing Rust solver ABI ' + name)
  return { memory, packet_v1, solve }
}

// A world owns one fixed buffer per kernel. Giving each
// WebAssembly buffer a private instance prevents another solver from
// resizing its Rust Vec or detaching its memory during a nested preview.
export function fixedBatch(name: FixedKernel, size: number, module = embeddedRigid()) {
  if (!module) {
    const packet = new Float64Array(size)
    const solve = nativeRigid()[name]
    return { packet, run: () => solve(packet) }
  }
  const batch = wasmBatch(name, module)
  batch.resize(size)
  return batch
}

type VariableKernel =
  | 'islands_v1'
  | 'relax_v2'
  | 'relax_v1'
  | 'joint_v1'
  | 'joint_v2'
  | 'displace_v1'
  | 'contact_frame_v2'
  | 'contact_frame_v1'
  | 'joint_v6'
  | 'joint_v5'
  | 'joint_v4'
  | 'joint_v3'
  | 'coupled_v1'
  | 'coupled_v2'
  | 'normal_v3'

// Each caller owns a Rust Vec. Resize only between solves, and read from
// batch.packet after run() since Rust scratch allocations can grow memory.
function wasmBatch(name: FixedKernel | VariableKernel, module: WebAssembly.Module) {
  const { memory, packet_v1, solve } = wasmBinding(module, name)
  let packet: Float64Array = new Float64Array(0)
  let ptr = 0
  return {
    resize(size: number) {
      if (!Number.isSafeInteger(size) || size <= 0 || size > 0xffffffff)
        throw Error('Invalid solver dimensions')
      if (size !== packet.length) {
        const next = packet_v1(size)
        if (!next) throw Error('Invalid solver dimensions')
        ptr = next
        packet = new Float64Array(memory.buffer, ptr, size)
      }
      return packet
    },
    get packet() {
      return packet
    },
    run() {
      const size = packet.length
      const code = solve() as number
      if (packet.buffer !== memory.buffer) packet = new Float64Array(memory.buffer, ptr, size)
      return code
    },
  }
}

export function variableBatch(name: VariableKernel, module = embeddedRigid()) {
  if (module) return wasmBatch(name, module)
  const solve = nativeRigid()[name]
  let scratch = new Float64Array(0)
  let packet = scratch
  return {
    resize(size: number) {
      if (!Number.isSafeInteger(size) || size <= 0) throw Error('Invalid solver dimensions')
      if (size !== packet.length) {
        if (scratch.length < size) scratch = new Float64Array(Math.max(size, 2 * scratch.length))
        packet = scratch.length === size ? scratch : scratch.subarray(0, size)
      }
      return packet
    },
    get packet() {
      return packet
    },
    run: () => solve(packet),
  }
}
function wasmSolver(module: WebAssembly.Module, name: keyof typeof outputStart) {
  const { memory, packet_v1, solve } = wasmBinding(module, name)
  return (packet: Float64Array, refine: boolean) => {
    const ptr = packet_v1(packet.length)
    if (!ptr) throw Error('Invalid constraint dimensions')
    new Float64Array(memory.buffer, ptr, packet.length).set(packet)
    const result = solve(Number(refine))
    if (result >= 0) {
      const start = outputStart[name](packet)
      packet.set(new Float64Array(memory.buffer, ptr + start * 8, packet.length - start), start)
    }
    return result as number
  }
}
export const wasmNormal = (module: WebAssembly.Module) => wasmSolver(module, 'normal_v2')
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
  solver ??= module ? wasmNormal(module) : nativeRigid().normal_v2
  return solver(packet, refine)
}

function singleKernel(name: 'motion_v1' | 'drive_v1' | 'joint_v1', module = embeddedRigid()) {
  if (!module) return nativeRigid()[name]
  const run = wasmSolver(module, name)
  return (packet: Float64Array) => run(packet, false)
}
export const driveKernel = (module?: WebAssembly.Module) => singleKernel('drive_v1', module)
export const jointKernel = (module?: WebAssembly.Module) => singleKernel('joint_v1', module)
export const motionKernel = (module?: WebAssembly.Module) => singleKernel('motion_v1', module)
