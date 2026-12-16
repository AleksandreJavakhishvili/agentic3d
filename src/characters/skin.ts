import type { Frame, Scene } from '../types.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { checkChain } from './ik.js'

type Rig = NonNullable<Scene['rigs']>[string]
type MeshPart = NonNullable<Scene['parts']>[string]

function header({ root, joint, tip, target, pole, blend }: Rig, dimensions: MeshPart['dimensions']) {
  return [...root, ...joint, ...tip, ...target, ...pole, blend, ...dimensions]
}

function sampler(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  audit: boolean,
  module?: WebAssembly.Module,
) {
  const batches = new Map<boolean, ReturnType<typeof fixedBatch>>()
  return (rig: Rig, matrix?: readonly number[]) => {
    const world = rig.targetSpace === 'world'
    const at = world ? 17 : 0
    let batch = batches.get(world)
    if (!batch) {
      batch = fixedBatch(
        world ? 'skin_world_v1' : audit ? 'skin_audit_v1' : 'skin_v1',
        at + 19 + positions.length,
        module,
      )
      if (audit) batch.packet.set(positions, at + 19)
      batches.set(world, batch)
    }
    if (world) {
      if (matrix?.length !== 16) throw Error('World target requires a part matrix')
      batch.packet[0] = Number(audit)
      batch.packet.set(matrix, 1)
    }
    batch.packet.set(header(rig, dimensions), at)
    if (!audit) batch.packet.set(positions, at + 19)
    checkChain(batch.run())
    return batch.packet.subarray(at)
  }
}

export function skinAuditSampler(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  module?: WebAssembly.Module,
) {
  const sample = sampler(positions, dimensions, true, module)
  return (rig: Rig, matrix?: readonly number[]) => {
    const [minimum, vertex, nonpositive, maximum] = sample(rig, matrix)
    return { minimum, vertex, nonpositive, maximum }
  }
}

// Internal borrowed view. Consume before the next sample of the same rig.
export function skinView(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  module?: WebAssembly.Module,
) {
  const sample = sampler(positions, dimensions, false, module)
  return (rig: Rig, matrix?: readonly number[]) => sample(rig, matrix).subarray(19)
}

// The input asset stays immutable, even when two actors share a bind mesh.
export function skinSampler(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  module?: WebAssembly.Module,
) {
  const sample = skinView(positions, dimensions, module)
  return (rig: Rig, matrix?: readonly number[]) => Array.from(sample(rig, matrix))
}

export function rigMotion(rest: Frame) {
  const { scene, model } = rest
  const bindings = Object.keys(scene.rigs ?? {}).map((name) => {
    const part = scene.parts?.[name]
    if (
      part?.shape !== 'mesh' ||
      !part.asset ||
      scene.physics?.cloth?.[name] ||
      scene.physics?.bodies[name]
    )
      throw Error('Rig requires a visual mesh part without cloth or a physics body: ' + name)
    const source = model.meshes['asset-' + part.asset]
    const sample = skinSampler(source.positions, part.dimensions)
    return { name, sample, indices: source.indices }
  })
  return (frame: Frame) => {
    if (!bindings.length) return
    frame.model.meshes = { ...frame.model.meshes }
    for (const { name, sample, indices } of bindings) {
      const object = frame.model.objects[name]
      if (!object) continue
      const mesh = 'rig-' + name
      frame.model.objects[name] = { ...object, mesh }
      frame.model.meshes[mesh] = { positions: sample(frame.scene.rigs![name], object.matrix), indices }
    }
  }
}
