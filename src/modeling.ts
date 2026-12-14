import { cutGeometry, cutSchema } from './diamond/cuts.js'
import { BufferGeometry, Float32BufferAttribute, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { z } from 'zod'
import { assetGeometry } from './assets.js'
import { serialize } from './geometry.js'
import type { Geometry } from './types.js'

const coord = z.number().min(-10000).max(10000)
const size = z.number().min(0.001).max(10000)
const xy = z.tuple([coord, coord])
const lathe = z.strictObject({
  kind: z.literal('lathe'),
  profile: z
    .array(z.tuple([z.number().min(0).max(10000), coord]))
    .min(2)
    .max(128),
  segments: z.int().min(8).max(256).default(96),
})
const extrude = z.strictObject({
  kind: z.literal('extrude'),
  polygon: z.array(xy).min(3).max(128),
  depth: size.default(1),
  bevel: z.number().min(0).max(5000).default(0),
})
const sweep = z.strictObject({
  kind: z.literal('sweep'),
  path: z
    .array(z.tuple([coord, coord, coord]))
    .min(2)
    .max(128),
  radius: size,
  segments: z.int().min(6).max(96).default(32),
})
const roundedBox = z.strictObject({
  kind: z.literal('roundedBox'),
  size: z.tuple([size, size, size]).default([1, 1, 1]),
  radius: size.default(0.1),
  segments: z.int().min(1).max(16).default(5),
})

function requireShape(ok: boolean, message: string): asserts ok {
  if (!ok) throw Error(message)
}

function difference(a: Vector2, b: Vector2) {
  return a.clone().sub(b)
}
function intersects(a: Vector2, b: Vector2, c: Vector2, d: Vector2) {
  const ab = difference(b, a),
    cd = difference(d, c)
  return (
    Math.max(a.x, b.x) >= Math.min(c.x, d.x) &&
    Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
    Math.max(a.y, b.y) >= Math.min(c.y, d.y) &&
    Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
    ab.cross(difference(c, a)) * ab.cross(difference(d, a)) <= 0 &&
    cd.cross(difference(a, c)) * cd.cross(difference(b, c)) <= 0
  )
}

// Work with open lists of vertices, with an implicit last-to-first edge.
function outline(points: Vector2[]) {
  const n = points.length
  requireShape(
    n >= 3 && n <= 130 && Math.abs(ShapeUtils.area(points)) > 1e-10,
    'Expected a nonzero outline',
  )
  for (let i = 0; i < n; i++) {
    const a = points[i],
      b = points[(i + 1) % n],
      c = points[(i + 2) % n]
    requireShape(
      a.distanceTo(b) >= 0.0001 && Math.abs(difference(b, a).cross(difference(c, b))) > 1e-10,
      'Repeated or collinear outline vertices',
    )
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      requireShape(!intersects(a, b, points[j], points[(j + 1) % n]), 'Outline intersects itself')
    }
  }
  return ShapeUtils.isClockWise(points) ? points.reverse() : points
}

function profile({ profile }: z.output<typeof lathe>) {
  const p = profile.map((v) => new Vector2(...v))
  requireShape(
    p.slice(1, -1).every((v) => v.x > 0),
    'Only profile ends can touch the axis',
  )
  if (p[0].x) p.unshift(new Vector2(0, p[0].y))
  if (p.at(-1)!.x) p.push(new Vector2(0, p.at(-1)!.y))
  return outline(p)
}

function footprint({ polygon, depth, bevel }: z.output<typeof extrude>) {
  requireShape(2 * bevel < depth, 'Bevel must be below half the depth')
  const p = outline(polygon.map((v) => new Vector2(...v)))
  if (!bevel) return { p, cap: p }
  const n = p.length
  const edges = p.map((a, i) => difference(p[(i + 1) % n], a).normalize())
  // Intersect adjacent parallel-offset lines at each miter.
  const cap = p.map((a, i) => {
    const prev = edges[(i + n - 1) % n],
      next = edges[i]
    const bisector = prev.clone().add(next)
    return a.clone().addScaledVector(new Vector2(-bisector.y, bisector.x), bevel / (1 + prev.dot(next)))
  })
  for (let i = 0; i < n; i++) {
    requireShape(difference(cap[(i + 1) % n], cap[i]).dot(edges[i]) > 0.0001, 'Bevel collapses an edge')
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n
      if (i === j || i === k) continue
      requireShape(
        !intersects(p[i], cap[i], p[j], p[k]) &&
          !intersects(p[i], cap[i], cap[j], cap[k]) &&
          !intersects(p[i], cap[i], p[j], cap[j]),
        'Bevel overlaps the outline',
      )
    }
  }
  requireShape(ShapeUtils.area(cap) > 0, 'Bevel collapses polygon')
  return { p, cap: outline(cap) }
}

type Section = { center: Vector3; u: Vector3; v: Vector3 }
function sections({ path, radius }: z.output<typeof sweep>) {
  requireShape(path.length >= 2 && path.length <= 128, 'Expected 2–128 path points')
  const p = path.map((v) => new Vector3(...v))
  const directions = p.slice(1).map((b, i) => {
    const delta = b.clone().sub(p[i])
    requireShape(delta.length() >= 0.0001, 'Repeated path point')
    return delta.normalize()
  })
  let tangent = directions[0]
  let u = new Vector3(0, 0, 1)
  if (Math.abs(tangent.z) > 0.9) u.set(1, 0, 0)
  u.cross(tangent).normalize().multiplyScalar(radius)
  let v = tangent.clone().cross(u)
  const rings = p.map((center, i) => {
    const next = directions[i] ?? tangent
    const plane = tangent.clone().add(next).normalize()
    const cosine = plane.dot(tangent)
    requireShape(cosine > 0.05, 'Path reverses too sharply')
    // Cut the incoming cylinder by the joint bisector plane. Parallel
    // transport puts the same ellipse on the outgoing cylinder.
    const project = (a: Vector3) => a.clone().addScaledVector(tangent, -a.dot(plane) / cosine)
    const ring = { center, u: project(u), v: project(v) }
    const rotation = new Quaternion().setFromUnitVectors(tangent, next)
    u = u.applyQuaternion(rotation)
    v = v.applyQuaternion(rotation)
    tangent = next
    return ring
  })
  function extent(r: Section, axis: Vector3) {
    return Math.hypot(r.u.dot(axis), r.v.dot(axis))
  }
  for (const [i, d] of directions.entries()) {
    const a = rings[i],
      b = rings[i + 1]
    requireShape(a.center.distanceTo(b.center) > extent(a, d) + extent(b, d), 'Tube too wide for bend')
    // Require a separating plane between nonadjacent spans. An ellipse
    // projects to center +/- extent, so this also bounds the faceted mesh.
    for (let j = 0; j < i - 1; j++) {
      const c = rings[j],
        e = rings[j + 1],
        f = directions[j]
      const axes = [d, f, d.clone().cross(f)]
      for (const x of [a, b])
        for (const y of [c, e]) {
          const delta = x.center.clone().sub(y.center)
          axes.push(
            delta,
            delta.clone().addScaledVector(d, -delta.dot(d)),
            delta.clone().addScaledVector(f, -delta.dot(f)),
          )
        }
      requireShape(
        axes.some((axis) => {
          const low = (r: Section) => r.center.dot(axis) - extent(r, axis)
          const high = (r: Section) => r.center.dot(axis) + extent(r, axis)
          return (
            Math.max(high(a), high(b)) < Math.min(low(c), low(e)) ||
            Math.max(high(c), high(e)) < Math.min(low(a), low(b))
          )
        }),
        'Tube spans overlap or lack clearance',
      )
    }
  }
  return rings
}

export const shapeSchema = z
  .discriminatedUnion('kind', [
    lathe,
    extrude,
    sweep,
    roundedBox,
    cutSchema.extend({ kind: z.literal('diamond') }),
  ])
  .superRefine((s, ctx) => {
    try {
      switch (s.kind) {
        case 'lathe':
          profile(s)
          break
        case 'extrude':
          footprint(s)
          break
        case 'sweep':
          sections(s)
          break
        case 'roundedBox':
          requireShape(2 * s.radius < Math.min(...s.size), 'Radius must be below half the shortest side')
      }
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message })
    }
  })

// Shared indices close seams and poles. A one-vertex ring is a triangle fan.
export function shapeGeometry(shape: z.output<typeof shapeSchema>): Geometry {
  if (shape.kind === 'diamond') {
    const { kind, ...cut } = shape
    return assetGeometry(cutGeometry(cut))
  }
  const positions: number[] = [],
    indices: number[] = [],
    normals: number[] = []
  function vertex(p: Vector3, n?: Vector3) {
    if (n) normals.push(...n.toArray())
    positions.push(...p.toArray())
    return positions.length / 3 - 1
  }
  function bridge(a: number[], b: number[]) {
    const count = Math.max(a.length, b.length)
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count
      if (a.length > 1) indices.push(a[i], a[j], b[j % b.length])
      if (b.length > 1) indices.push(a[i % a.length], b[j], b[i])
    }
  }
  function circle(count: number, point: (x: number, y: number) => number) {
    return Array.from({ length: count }, (_, i) => {
      const angle = (2 * Math.PI * i) / count
      return point(Math.cos(angle), Math.sin(angle))
    })
  }
  switch (shape.kind) {
    case 'lathe': {
      const p = profile(shape)
      let prev: number[] = []
      p.forEach((a, i) => {
        const before = difference(a, p[i - 1] ?? a).normalize()
        const after = difference(p[i + 1] ?? a, a).normalize()
        const t = before.add(after).normalize()
        const ring =
          a.x === 0
            ? [vertex(new Vector3(0, 0, a.y), new Vector3(0, 0, i ? 1 : -1))]
            : circle(shape.segments, (x, y) =>
                vertex(new Vector3(a.x * x, a.x * y, a.y), new Vector3(t.y * x, t.y * y, -t.x)),
              )
        if (i) bridge(prev, ring)
        prev = ring
      })
      break
    }
    case 'extrude': {
      const { p, cap } = footprint(shape)
      const layer = (points: Vector2[], z: number) => points.map((a) => vertex(new Vector3(a.x, a.y, z)))
      const bottom = layer(cap, 0),
        top = layer(cap, shape.depth)
      if (shape.bevel) {
        const low = layer(p, shape.bevel),
          high = layer(p, shape.depth - shape.bevel)
        bridge(bottom, low)
        bridge(low, high)
        bridge(high, top)
      } else bridge(bottom, top)
      const faces = ShapeUtils.triangulateShape(cap, [])
      requireShape(faces.length === cap.length - 2, 'Could not triangulate polygon')
      for (const [a, b, c] of faces)
        indices.push(bottom[c], bottom[b], bottom[a], top[a], top[b], top[c])
      break
    }
    case 'sweep': {
      const rings = sections(shape)
      let prev = [vertex(rings[0].center)]
      for (const { center, u, v } of rings) {
        const ring = circle(shape.segments, (x, y) =>
          vertex(center.clone().addScaledVector(u, x).addScaledVector(v, y)),
        )
        bridge(prev, ring)
        prev = ring
      }
      bridge(prev, [vertex(rings.at(-1)!.center)])
      break
    }
    case 'roundedBox': {
      const box = serialize(new RoundedBoxGeometry(...shape.size, shape.segments, shape.radius))
      // Three emits a triangle soup with identical positions on face seams.
      const seen = new Map<string, number>()
      for (const i of box.indices) {
        const p = new Vector3().fromArray(box.positions, 3 * i)
        const key = p.toArray().join(',')
        let index = seen.get(key)
        if (index === undefined) {
          index = vertex(p, new Vector3().fromArray(box.normals!, 3 * i))
          seen.set(key, index)
        }
        indices.push(index)
      }
      requireShape(
        seen.size === 6 * (2 * shape.segments + 1) ** 2 + 2,
        'Rounded box exceeds mesh precision',
      )
      break
    }
  }
  const result = assetGeometry({ positions, indices, normals: normals.length ? normals : undefined })
  const points = new Float32Array(result.positions)
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  for (let i = 0; i < indices.length; i += 3) {
    a.fromArray(points, 3 * indices[i])
    b.fromArray(points, 3 * indices[i + 1])
    c.fromArray(points, 3 * indices[i + 2])
    requireShape(b.sub(a).cross(c.sub(a)).lengthSq() > 0, 'Shape detail exceeds mesh precision')
  }
  if (!result.normals) {
    const mesh = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(points, 3))
      .setIndex(indices)
    mesh.computeVertexNormals()
    result.normals = serialize(mesh).normals
  }
  return result
}
