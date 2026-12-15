import { z } from 'zod'
import { id } from '../id.js'
import { armLandmarks } from '../schema.js'
import { fusionShape, editableFusion } from '../fusion.js'
import { characterSculpt, type CharacterAssembly, type P } from './sculpt.js'
import { sculptArm } from './anatomy.js'
export { skinSampler } from './skin.js'
export { solveTwoBone, type TwoBoneTarget } from './ik.js'
import { evaluate, patch } from '../scene.js'
import type { Scene } from '../types.js'

export { characterSculpt, type CharacterAssembly, type Space as CharacterSpace } from './sculpt.js'
export { sculptArm, sculptTorso, type ArmPose } from './anatomy.js'

export type SkinGroup = { name: string; parts: string[]; smooth: number; resolution?: number }
// Fuse independent regions from a single evaluated assembly. Keep construction
// geometry editable, and reject disjoint anatomy before returning a scene.
export function characterSkin(source: Scene, groups: SkinGroup[]) {
  const frame = evaluate(source)
  const used = new Set<string>()
  const parts: Record<string, NonNullable<Scene['parts']>[string] | null> = Object.create(null)
  const fusions: NonNullable<Scene['fusions']> = Object.create(null)
  for (const group of groups) {
    if (fusions[group.name]) throw Error('Duplicate skin name ' + group.name)
    for (const id of group.parts) {
      if (used.has(id)) throw Error('Shared skin input ' + id)
      used.add(id)
    }
    const { changes } = continuousSkin(frame, group)
    Object.assign(parts, changes.parts)
    Object.assign(fusions, changes.fusions)
  }
  return patch(frame.scene, { parts, fusions })
}

function continuousSkin(frame: ReturnType<typeof evaluate>, group: SkinGroup) {
  const result = editableFusion(frame, group)
  if (result.components !== 1 || result.audit.degenerate)
    throw Error(group.name + ' must form one continuous surface. Check pose, overlap and resolution.')
  return result
}

export const armShape = {
  name: id.refine((s) => s.length <= 55, 'Leave room for anatomy suffixes'),
  material: id,
  ...armLandmarks.shape,
  girth: armLandmarks.shape.girth.default(1),
  resolution: fusionShape.resolution,
}
const armSchema = z.strictObject(armShape)
export function buildArm(scene: Scene, pose: z.input<typeof armSchema>) {
  const { name, material, shoulder, elbow, wrist, girth, resolution } = armSchema.parse(pose)
  if (!scene.materials[material]) throw Error('Unknown material ' + material)
  const scale = Math.hypot(...shoulder.map((x, i) => x - elbow[i])) / 60
  if (!scale) throw Error('Coincident shoulder and elbow')
  const local = (p: P) => p.map((x, i) => (x - elbow[i]) / scale) as P
  const assembly: CharacterAssembly = { parts: {}, assets: {}, shapes: {} }
  const model = characterSculpt(assembly, { prefix: name, origin: elbow, scale })
  const { parts } = sculptArm(model, {
    shoulder: local(shoulder),
    elbow: [0, 0, 0],
    wrist: local(wrist),
    skin: material,
    girth,
  })
  for (const key of [name, ...parts]) {
    if (scene.parts?.[key] || scene.assets?.[key] || scene.fusions?.[key] || scene.shapes?.[key])
      throw Error('Character ID already exists: ' + key)
  }
  const frame = evaluate(patch(scene, assembly))
  const { changes, ...report } = continuousSkin(frame, { name, parts, resolution, smooth: 4 * scale })
  const arm = { shoulder, elbow, wrist, girth }
  return {
    ...report,
    arm,
    changes: {
      assets: assembly.assets,
      fusions: { [name]: { ...changes.fusions[name], arm } },
      parts: { [name]: changes.parts[name] },
    },
  }
}
