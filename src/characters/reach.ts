import { isDeepStrictEqual } from 'node:util'
import { sceneSchema } from '../schema.js'
import type { Scene } from '../types.js'
import { buildArm } from './index.js'
import { solveTwoBone } from './ik.js'
import type { P } from './sculpt.js'

const distance = (a: P, b: P) => Math.hypot(...a.map((x, i) => x - b[i]))

export function reachArm(scene: Scene, name: string, target: P, pole: P) {
  const recipe = scene.fusions?.[name]
  const part = scene.parts?.[name]
  if (!recipe?.arm || part?.asset !== name || part.shape !== 'mesh')
    throw Error('Expected a saved character_arm with landmarks')
  const { shoulder, elbow, wrist, girth } = recipe.arm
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
