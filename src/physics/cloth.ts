import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import type { Frame } from '../types.js'
import { auditMesh } from '../mesh.js'
import { id } from '../id.js'
import { layerFields } from './layers.js'

const particles = z.array(z.int().nonnegative()).max(4096)
export const clothSchema = z.strictObject({
  mass: z.number().positive().max(10000).describe('Total mass in kg'),
  radius: z.number().positive().max(100).describe('Particle collision radius in mm'),
  selfCollision: z
    .boolean()
    .optional()
    .describe('Native only. Keep nonadjacent regions of this sheet apart.'),
  attachments: z
    .record(id, particles.nonempty())
    .optional()
    .describe(
      'Rigid body names mapped to vertex indices. Each vertex follows its initial body-local offset.',
    ),
  pins: particles.default([]).describe('World-fixed vertex indices of the evaluated mesh'),
  damping: z.number().nonnegative().max(1000).default(0),
  friction: z.number().nonnegative().default(0.5),
  ...layerFields,
})

export function clothInput(
  { scene, model }: Frame,
  name: string,
  config: z.output<typeof clothSchema>,
  groups: number,
  rigid: Set<string>,
) {
  const part = scene.parts?.[name]
  if (
    part?.shape !== 'mesh' ||
    part.parent ||
    scene.animation?.tracks.some((t) => t.target.startsWith('parts.' + name + '.'))
  )
    throw Error('Cloth requires an independent unanimated mesh part: ' + name)
  if (
    Object.values(scene.parts ?? {}).some((p) => p.parent === name) ||
    Object.values(scene.fibers ?? {}).some((layer) => layer.source === name)
  )
    throw Error('Cloth cannot carry rigid children or fiber layers: ' + name)
  const object = model.objects[name]
  const mesh = model.meshes[object.mesh]
  const count = mesh.positions.length / 3
  if (count > 4096 || mesh.indices.length > 8192 * 3)
    throw Error('Cloth exceeds 4096 vertices or 8192 triangles: ' + name)
  if (config.pins.some((i) => i >= count) || new Set(config.pins).size !== config.pins.length)
    throw Error('Expected unique cloth pins in vertex range: ' + name)
  const assigned = new Set(config.pins)
  for (const [body, vertices] of Object.entries(config.attachments ?? {})) {
    if (!rigid.has(body)) throw Error('Expected a rigid attachment body: ' + body)
    for (const i of vertices) {
      if (i >= count || assigned.has(i))
        throw Error('Expected unique cloth attachments disjoint from pins: ' + name)
      assigned.add(i)
    }
  }
  const matrix = new Matrix4().fromArray(object.matrix)
  const point = new Vector3()
  const positions = new Float32Array(mesh.positions.length)
  for (let i = 0; i < positions.length; i += 3)
    point.fromArray(mesh.positions, i).applyMatrix4(matrix).toArray(positions, i)
  const { degenerate, edges } = auditMesh({ positions: Array.from(positions), indices: mesh.indices })
  if (
    !positions.every(Number.isFinite) ||
    degenerate ||
    edges.nonManifold ||
    edges.windingConflicts ||
    new Set(mesh.indices).size !== count
  )
    throw Error(
      'Expected finite, consistently wound cloth with no degenerate triangles or unused vertices: ' +
        name,
    )
  return { name, config, positions, indices: new Uint32Array(mesh.indices), groups }
}

export function clothSummary(rest: Float32Array, current: Float32Array) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  let peak = 0
  for (let i = 0; i < current.length; i++) {
    min[i % 3] = Math.min(current[i], min[i % 3])
    max[i % 3] = Math.max(current[i], max[i % 3])
    if (i % 3 === 0)
      peak = Math.max(
        peak,
        Math.hypot(current[i] - rest[i], current[i + 1] - rest[i + 1], current[i + 2] - rest[i + 2]),
      )
  }
  return { minMm: min, maxMm: max, maxDisplacementMm: peak }
}

export function applyCloth(frame: Frame, particles: (name: string) => Float32Array) {
  const { model } = frame
  model.meshes = { ...model.meshes }
  for (const name of Object.keys(frame.scene.physics?.cloth ?? {})) {
    const { mesh, matrix } = model.objects[name]
    const inverse = new Matrix4().fromArray(matrix).invert()
    const points = particles(name),
      positions: number[] = []
    const point = new Vector3()
    for (let i = 0; i < points.length; i += 3)
      point.fromArray(points, i).applyMatrix4(inverse).toArray(positions, i)
    model.meshes[mesh] = { positions, indices: model.meshes[mesh].indices }
  }
}
