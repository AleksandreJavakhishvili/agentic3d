import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { id } from './id.js'
import { shapeSchema, sweepPlacement, type SweepCaps } from './modeling.js'
import type { Frame, Scene } from './types.js'

export const joinSweepsShape = {
  parts: z.array(id).min(2).max(127).describe('Circular sweeps in path order, end to start'),
  asset: id.describe('New shared sweep definition'),
}

type Point = [number, number, number]
export function joinSweeps({ scene, model }: Frame, parts: string[], asset: string) {
  if (scene.physics || scene.game || scene.animation) throw Error('Join requires a static scene')
  if (scene.shapes?.[asset]) throw Error('Shape already exists ' + asset)
  const selected = new Set(parts)
  if (selected.size !== parts.length || parts.length < 2)
    throw Error('Expected at least two distinct parts')
  for (const p of Object.values(scene.parts ?? {}))
    if (p.parent && selected.has(p.parent)) throw Error('Cannot move parent ' + p.parent)
  const path: Point[] = [],
    radius: [number, number][] = [],
    ranges: [number, number][] = []
  const caps: SweepCaps = ['flat', 'flat']
  let segments = 0
  for (const name of parts) {
    const part = scene.parts?.[name]
    const shape = part?.asset && scene.shapes?.[part.asset]
    if (!part || part.shape !== 'procedural' || !shape || shape.kind !== 'sweep' || part.sweepSpans)
      throw Error('Expected complete sweep ' + name)
    if (name === parts[0] && shape.caps) caps[0] = shape.caps[0]
    if (name === parts.at(-1) && shape.caps) caps[1] = shape.caps[1]
    const { position, dimensions } = sweepPlacement(shape)
    const scale = part.dimensions[0] / dimensions[0]
    if (part.dimensions.some((d, i) => Math.abs(d / dimensions[i] - scale) > 1e-8 * scale))
      throw Error('Nonuniform scaling on ' + name)
    const world = new Matrix4().fromArray(model.objects[name].matrix)
    const start = Math.max(0, path.length - 1)
    segments = Math.max(segments, shape.segments)
    const center = new Vector3(...position),
      size = new Vector3(...dimensions)
    shape.path.forEach((p, i) => {
      const point = new Vector3(...p).sub(center).divide(size).applyMatrix4(world)
      const [a, b] = typeof shape.radius === 'number' ? [shape.radius, shape.radius] : shape.radius[i]
      if (a !== b) throw Error('Expected circular sections on ' + name)
      const r = a * scale
      if (!i && path.length) {
        if (
          point.distanceTo(new Vector3(...path.at(-1)!)) > 1e-7 ||
          Math.abs(r - radius.at(-1)![0]) > 1e-7
        )
          throw Error('Mismatched endpoint or radius at ' + name)
        return
      }
      path.push(point.toArray())
      radius.push([r, r])
    })
    ranges.push([start, path.length - 1])
  }
  if (
    new Vector3(...path[0]).distanceTo(new Vector3(...path.at(-1)!)) <= 1e-7 &&
    Math.abs(radius[0][0] - radius.at(-1)![0]) <= 1e-7
  ) {
    caps.fill('flat')
    path[path.length - 1] = path[0]
    radius[radius.length - 1] = radius[0]
  }
  const joined = shapeSchema.parse({
    kind: 'sweep',
    path,
    radius,
    segments,
    ...(caps.includes('round') && { caps }),
  })
  if (joined.kind !== 'sweep') throw Error('Expected sweep')
  const placement = sweepPlacement(joined)
  const updates: NonNullable<Scene['parts']> = {}
  parts.forEach((name, i) => {
    updates[name] = {
      ...scene.parts![name],
      asset,
      ...placement,
      parent: null,
      rotation: [0, 0, 0],
      sweepSpans: ranges[i],
    }
  })
  return { shapes: { [asset]: joined }, parts: updates }
}
