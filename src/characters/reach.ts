import { isDeepStrictEqual } from 'node:util'
import { sceneSchema } from '../schema.js'
import type { Scene } from '../types.js'
import { buildArm } from './index.js'
import { solveTwoBone } from './ik.js'
import type { P } from './sculpt.js'

const distance = (a: P, b: P) => Math.hypot(...a.map((x, i) => x - b[i]))

function savedArm(scene: Scene, name: string) {
  const recipe = scene.fusions?.[name]
  const part = scene.parts?.[name]
  if (!recipe?.arm || part?.asset !== name || part.shape !== 'mesh')
    throw Error('Expected a saved character_arm with landmarks')
  return { recipe, part, arm: recipe.arm }
}

export function bindArm(scene: Scene, name: string) {
  if (scene.rigs?.[name]) throw Error('Arm already bound: ' + name)
  const { recipe, part, arm } = savedArm(scene, name)
  const bounds = recipe.reference
  if (!bounds) throw Error('Missing arm reference bounds')
  const local = (p: P) =>
    p.map((x, i) => ((x - bounds.min[i]) / bounds.extent[i] - 0.5) * part.dimensions[i]) as P
  const root = local(arm.shoulder),
    joint = local(arm.elbow),
    tip = local(arm.wrist)
  return {
    root,
    joint,
    tip,
    target: tip,
    pole: joint,
    blend: 0.22 * Math.min(distance(root, joint), distance(joint, tip)),
  }
}

export function reachArm(scene: Scene, name: string, target: P, pole: P) {
  if (scene.rigs?.[name]) throw Error('Edit the rig target or remove the rig before rebuilding the arm')
  const { recipe, part, arm } = savedArm(scene, name)
  const { shoulder, elbow, wrist, girth } = arm
  const lengths: [number, number] = [distance(shoulder, elbow), distance(elbow, wrist)]
  const joint = solveTwoBone({ root: shoulder, target, pole, lengths })
  // Reconstruct on a scratch assembly so unrelated scene references stay valid.
  const scratch: Scene = {
    version: 1,
    name: 'Arm',
    generator: 'assembly',
    parameters: {},
    materials: scene.materials,
    camera: scene.camera,
    lights: {},
    exposure: 0,
  }
  const options = { name, material: part.material, resolution: recipe.resolution, girth, shoulder }
  const original = buildArm(scratch, { ...options, elbow, wrist }).changes
  const expected = sceneSchema.parse({ ...scratch, ...original })
  const sources = new Set(Object.keys(original.assets))
  const consumers = [
    scene.parts,
    ...Object.values(scene.prefabs ?? {}).map((p) => p.parts),
    ...Object.entries(scene.fusions ?? {})
      .filter(([key]) => key !== name)
      .map(([, f]) => f.inputs),
  ]
  for (const group of consumers)
    for (const other of Object.values(group ?? {}))
      if (other.asset && sources.has(other.asset))
        throw Error('Arm source also used by another part: ' + other.asset)
  if (
    !isDeepStrictEqual(recipe, expected.fusions![name]) ||
    !isDeepStrictEqual(part, expected.parts![name]) ||
    [...sources].some(
      (key) =>
        scene.subdivision?.[key] || !isDeepStrictEqual(scene.assets?.[key], expected.assets![key]),
    )
  )
    throw Error('Arm has manual edits. Reposing would overwrite them.')
  return buildArm(scratch, { ...options, elbow: joint, wrist: target })
}
