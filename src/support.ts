import { Vector3 } from 'three'
import { z } from 'zod'
import { id } from './id.js'
import { nextCorner } from './mesh.js'
import { patch, evaluate } from './scene.js'
import { worldMesh, shiftedPosition } from './world-geometry.js'
import type { Frame, Scene } from './types.js'

export const footprintShape = {
  objects: z.array(id).min(1).max(64),
  planeZ: z.number().describe('World Z of an infinite horizontal support plane in mm'),
  tolerance: z.number().min(0).default(0.001),
}
export const supportShape = {
  ...footprintShape,
  loadXY: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('World XY of a vertical load, e.g. projected center of mass'),
  minMargin: z
    .number()
    .nonnegative()
    .optional()
    .describe(
      'With seat and loadXY, move the selected supports together in XY to achieve this edge margin in mm',
    ),
  seat: z
    .boolean()
    .default(false)
    .describe('Propose independent vertical translations of static parts and their descendants'),
}
const schema = z.strictObject(supportShape)
type Options = z.output<typeof schema>
type XY = [number, number]
function cross(a: XY, b: XY, c: XY) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
function hull(points: XY[]) {
  const sorted = points
    .sort(([x, y], [u, v]) => x - u || y - v)
    .filter(([x, y], i, a) => !i || a[i - 1][0] !== x || a[i - 1][1] !== y)
  if (sorted.length <= 2) return sorted
  function chain(list: XY[]) {
    const result: XY[] = []
    for (const p of list) {
      while (result.length >= 2 && cross(result[result.length - 2], result[result.length - 1], p) <= 0)
        result.pop()
      result.push(p)
    }
    result.pop()
    return result
  }
  return chain(sorted).concat(chain(sorted.reverse()))
}
// Intersect inward-shifted edge half-planes, then project the fixed load
// onto the feasible polygon. Translating the supports by the opposite
// displacement preserves their spacing and minimizes horizontal travel.
function balance(polygon: XY[], load: XY, margin: number): XY {
  let inset = polygon
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length]
    const distance = (p: XY) => edgeDistance(a, b, p) - margin
    const clipped: XY[] = []
    for (let j = 0; j < inset.length; j++) {
      const p = inset[j],
        q = inset[(j + 1) % inset.length]
      const u = distance(p),
        v = distance(q)
      if (u >= 0) clipped.push(p)
      if (u >= 0 !== v >= 0) {
        const t = u / (u - v)
        clipped.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])])
      }
    }
    if (!clipped.length) throw Error('Requested margin exceeds the available footprint')
    inset = clipped
  }
  let best: XY = [0, 0],
    length = Infinity
  for (let i = 0; i < inset.length; i++) {
    const p = inset[i],
      q = inset[(i + 1) % inset.length]
    const x = load[0] - p[0],
      y = load[1] - p[1],
      dx = q[0] - p[0],
      dy = q[1] - p[1]
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)))
    const delta: XY = [x - t * dx, y - t * dy]
    const d = Math.hypot(...delta)
    if (d < length) {
      length = d
      best = delta
    }
  }
  return best
}
function edgeDistance(a: XY, b: XY, p: XY) {
  return cross(a, b, p) / Math.hypot(a[0] - b[0], a[1] - b[1])
}

// Allow for roundoff when a transformed mesh lies exactly on the plane.
export function supportState(clearance: number, tolerance: number) {
  const band = tolerance + 1e-9
  return clearance > band ? 'floating' : clearance < -band ? 'embedded' : 'contact'
}

export function measureSupport(
  { model }: Frame,
  { objects, planeZ, tolerance, loadXY }: Omit<Options, 'seat' | 'minMargin'>,
  polygonLimit = 256,
) {
  const footprint: XY[] = []
  let corners = 0
  const parts = objects.map((name) => {
    const obj = model.objects[name]
    if (!Object.hasOwn(model.objects, name)) throw Error('Unknown object ' + name)
    corners += model.meshes[obj.mesh].indices.length
    if (corners > 1500000) throw Error('Support check exceeds 500000 triangles')
    const { points, indices } = worldMesh(model, name)
    let bottom = Infinity
    for (const i of indices) bottom = Math.min(bottom, points[i].z)
    const clearance = bottom - planeZ
    const state = supportState(clearance, tolerance)
    if (state === 'contact') {
      // Clip to the upper edge of the tolerance band. The lower edge is
      // already below the entire part. Include cuts through triangle edges.
      const cutoff = Math.max(bottom, planeZ + tolerance)
      const seen = new Set<number>()
      for (let i = 0; i < indices.length; i++) {
        const a = points[indices[i]],
          b = points[indices[nextCorner(i)]]
        if (a.z <= cutoff && !seen.has(indices[i])) {
          footprint.push([a.x, a.y])
          seen.add(indices[i])
        }
        if (a.z <= cutoff !== b.z <= cutoff) {
          const [low, high] = a.z <= cutoff ? [a, b] : [b, a]
          const t = (cutoff - low.z) / (high.z - low.z)
          footprint.push([low.x + t * (high.x - low.x), low.y + t * (high.y - low.y)])
        }
      }
    }
    return { name, clearance, state }
  })
  const polygon = hull(footprint)
  let limitingEdgeXY: [XY, XY] | undefined
  let twiceArea = 0,
    margin = Infinity
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length]
    twiceArea += cross(polygon[0], a, b)
    if (loadXY && polygon.length >= 3) {
      const distance = edgeDistance(a, b, loadXY)
      if (distance < margin) {
        margin = distance
        limitingEdgeXY = [a, b]
      }
    }
  }
  return {
    parts,
    allSeated: parts.every((p) => p.state === 'contact'),
    areaMm2: twiceArea / 2,
    ...(limitingEdgeXY && { limitingEdgeXY }),
    vertices: polygon.length,
    polygonXY: polygon.length <= polygonLimit ? polygon : undefined,
    marginMm: Number.isFinite(margin) ? margin : null,
  }
}
export function support(
  frame: Frame,
  args: Options,
  source: Scene,
  temporary?: Parameters<typeof patch>[1],
) {
  if (new Set(args.objects).size !== args.objects.length) throw Error('Select distinct support objects')
  const { minMargin, loadXY } = args
  if (minMargin !== undefined && (!loadXY || !args.seat))
    throw Error('minMargin requires seat and loadXY')
  const report = measureSupport(frame, args)
  if (!args.seat) return { ...report, fit: undefined }
  function trial([x, y]: XY) {
    const parts = { ...temporary?.parts }
    for (const { name, clearance } of report.parts) {
      for (let p = frame.scene.parts?.[name]?.parent; p; p = frame.scene.parts?.[p]?.parent)
        if (args.objects.includes(p)) throw Error('Select independent parts without selected ancestors')
      parts[name] = {
        ...parts[name],
        position: shiftedPosition(frame, name, new Vector3(x, y, -clearance)),
      }
    }
    const changes = { ...temporary, parts }
    const verified = measureSupport(evaluate(patch(source, changes)), args)
    return { changes, verified }
  }
  let shiftXY: XY = [0, 0]
  let fit = trial(shiftXY)
  if (minMargin !== undefined && loadXY) {
    const { polygonXY, marginMm } = fit.verified
    if (marginMm === null) throw Error('Margin requires a nonzero support area')
    if (marginMm < minMargin) {
      if (!polygonXY) throw Error('Margin correction requires at most 256 hull vertices')
      shiftXY = balance(polygonXY, loadXY, minMargin)
      fit = trial(shiftXY)
      if (fit.verified.marginMm === null || fit.verified.marginMm < minMargin - 1e-8)
        throw Error('Could not verify requested margin')
    }
  }
  if (!fit.verified.allSeated || fit.verified.parts.some((p) => Math.abs(p.clearance) > 1e-8))
    throw Error('Could not verify seat positions')
  return { ...report, fit: { ...fit, shiftXY } }
}
