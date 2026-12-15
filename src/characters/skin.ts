import type { Frame, Scene } from '../types.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { checkChain } from './ik.js'

type Rig = NonNullable<Scene['rigs']>[string]
type MeshPart = NonNullable<Scene['parts']>[string]

function header({ root, joint, tip, target, pole, blend }: Rig, dimensions: MeshPart['dimensions']) {
  return [...root, ...joint, ...tip, ...target, ...pole, blend, ...dimensions]
}

export function skinAuditSampler(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  module?: WebAssembly.Module,
) {
  const batch = fixedBatch('skin_audit_v1', 19 + positions.length, module)
  batch.packet.set(positions, 19)
  return (rig: Rig) => {
    batch.packet.set(header(rig, dimensions))
    checkChain(batch.run())
    const [minimum, vertex, nonpositive, maximum] = batch.packet
    return { minimum, vertex, nonpositive, maximum }
  }
}

// The input asset stays immutable, even when two actors share a bind mesh.
export function skinSampler(
  positions: number[],
  dimensions: MeshPart['dimensions'],
  module?: WebAssembly.Module,
) {
  const batch = fixedBatch('skin_v1', 19 + positions.length, module)
  return (rig: Rig) => {
    batch.packet.set(header(rig, dimensions))
    batch.packet.set(positions, 19)
    checkChain(batch.run())
    return Array.from(batch.packet.subarray(19))
  }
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
      frame.model.meshes[mesh] = { positions: sample(frame.scene.rigs![name]), indices }
    }
  }
}
