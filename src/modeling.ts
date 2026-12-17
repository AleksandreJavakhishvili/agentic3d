import { plateProfile, plateSchema } from './plate.js'
import { groomMesh, groomShape, groomSize } from './groom.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { heightfield } from './heightfield.js'
import { blendGeometry, blendGrid } from './blend.js'
import { cutGeometry, cutSchema } from './diamond/cuts.js'
import { BufferGeometry, Float32BufferAttribute, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { z } from 'zod'
import { assetPlacement, assetGeometry } from './assets.js'
import { recomputeNormals } from './mesh.js'
import { serialize } from './geometry.js'
import type { Geometry } from './types.js'

const coord = z.number().min(-10000).max(10000)
const size = z.number().min(0.001).max(10000)
const xy = z.tuple([coord, coord])
const xyz = z.tuple([coord, coord, coord])
const blend = z.strictObject({
  kind: z.literal('blend'),
  strokes: z
    .array(z.strictObject({ start: xyz, end: xyz, radius: size, endRadius: size.optional() }))
    .min(1)
    .max(32)
    .describe('Ordered smooth union of tapered round strokes. Use equal endpoints for a sphere.'),
  smooth: z
    .number()
    .min(0)
    .max(10000)
    .default(0)
    .describe('Blend distance in source coordinates. Zero keeps sharp joins.'),
  resolution: z
    .int()
    .min(12)
    .max(96)
    .default(48)
    .describe('Grid cells across the longest source dimension.'),
})
export type Blend = z.output<typeof blend>
const lathe = z.strictObject({
  kind: z.literal('lathe'),
  closed: z.boolean().optional(),
  profile: z
    .array(z.tuple([z.number().min(0).max(10000), coord]))
    .min(2)
    .max(128),
  segments: z.int().min(8).max(256).default(96),
})
const extrude = z.strictObject({
  kind: z.literal('extrude'),
  polygon: z.array(xy).min(3).max(128),
  holes: z.array(z.array(xy).min(3).max(128)).max(32).optional(),
  creaseAngle: z.number().min(0).max(180).optional(),
  depth: size.default(1),
  bevel: z.number().min(0).max(5000).default(0),
})
const capStyle = z.enum(['flat', 'round'])
export type SweepCaps = [z.infer<typeof capStyle>, z.infer<typeof capStyle>]
const sweep = z.strictObject({
  caps: z
    .tuple([capStyle, capStyle])
    .optional()
    .describe('Start and end of open paths, flat by default'),
  kind: z.literal('sweep'),
  path: z.array(xyz).min(2).max(128),
  radius: z
    .union([
      size,
      z
        .array(z.tuple([size, size]))
        .min(2)
        .max(128),
    ])
    .describe('Constant circular radius or one pair of ellipse radii per path point'),
  segments: z.int().min(6).max(96).default(32),
})
const loft = z.strictObject({
  kind: z.literal('loft'),
  sections: z
    .array(
      z.strictObject({
        z: coord,
        profile: z.array(xy).min(3).max(32),
      }),
    )
    .min(2)
    .max(64)
    .describe(
      'Increasing Z stations with corresponding convex XY control loops in counterclockwise order. Omit the repeated closing vertex.',
    ),
  steps: z
    .int()
    .min(1)
    .max(16)
    .default(4)
    .describe('Intervals between stations. One connects stations directly.'),
  rounding: z
    .int()
    .min(1)
    .max(12)
    .default(4)
    .describe('Samples per periodic cubic spline span. One preserves polygon corners.'),
  creaseAngle: z.number().min(0).max(180).optional(),
})

function loftSize(s: z.output<typeof loft>) {
  const m = s.sections[0].profile.length
  const count = ((s.sections.length - 1) * s.steps + 1) * m * s.rounding
  requireShape(count <= 65534, 'Loft exceeds 65536 vertices')
  requireShape(
    s.sections.every(
      (section, i) => section.profile.length === m && (!i || section.z > s.sections[i - 1].z),
    ),
    'Loft requires matching profile counts and increasing Z',
  )
  return { count, m }
}

function loftMesh(s: z.output<typeof loft>) {
  const { count, m } = loftSize(s)
  const start = 4 + s.sections.length * (1 + 2 * m)
  const batch = fixedBatch('loft_v1', start + 3 * (count + 2) + 6 * count)
  const p = batch.packet
  p.set([s.sections.length, m, s.steps, s.rounding])
  let at = 4
  for (const { z, profile } of s.sections) {
    p[at++] = z
    for (const [x, y] of profile) {
      p[at++] = x
      p[at++] = y
    }
  }
  requireShape(
    batch.run() === count + 2,
    'Loft profiles and intermediate sections must be convex and counterclockwise with aligned edges',
  )
  const end = start + 3 * (count + 2)
  return { positions: Array.from(p.subarray(start, end)), indices: Array.from(p.subarray(end)) }
}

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

function profile({ profile, closed }: z.output<typeof lathe>) {
  const p = profile.map((v) => new Vector2(...v))
  if (closed) {
    requireShape(
      p.length >= 3 && p.every((v) => v.x > 0),
      'Closed lathe needs at least three vertices off the axis',
    )
    return outline(p)
  }
  requireShape(
    p.slice(1, -1).every((v) => v.x > 0),
    'Only profile ends can touch the axis',
  )
  if (p[0].x) p.unshift(new Vector2(0, p[0].y))
  if (p.at(-1)!.x) p.push(new Vector2(0, p.at(-1)!.y))
  return outline(p)
}

function rim(p: Vector2[], bevel: number) {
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

function contains(loop: Vector2[], p: Vector2) {
  let inside = false
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i],
      b = loop[(i + 1) % loop.length]
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
      inside = !inside
  }
  return inside
}

function footprint({ polygon, holes = [], bevel, depth }: z.output<typeof extrude>) {
  requireShape(2 * bevel < depth, 'Bevel must be below half the depth')
  const loops = [polygon, ...holes]
  requireShape(
    loops.reduce((n, l) => n + l.length, 0) <= 1024,
    'Extrusion exceeds 1024 vertices per layer',
  )
  const rings = loops.map((loop, i) => {
    const { p, cap } = rim(outline(loop.map((v) => new Vector2(...v))), i ? -bevel : bevel)
    return i ? { p: p.slice().reverse(), cap: cap.slice().reverse() } : { p, cap }
  })
  for (const key of (bevel ? ['p', 'cap'] : ['p']) as ('p' | 'cap')[]) {
    rings.forEach((ring, i) => {
      const a = ring[key]
      for (let j = 0; j < i; j++) {
        const b = rings[j][key]
        requireShape(
          contains(b, a[0]) === (j === 0) && !contains(a, b[0]),
          'Holes must stay inside the outline and cannot nest',
        )
        for (let u = 0; u < a.length; u++)
          for (let v = 0; v < b.length; v++)
            requireShape(
              !intersects(a[u], a[(u + 1) % a.length], b[v], b[(v + 1) % b.length]),
              'Extrusion contours touch or intersect',
            )
      }
    })
  }
  return rings
}

// The CAD writer uses the same vertex ids as the mesh before shading splits.
export function extrusionTopology(input: z.output<typeof extrude | typeof plateSchema>) {
  const shape = input.kind === 'plate' ? plateProfile(input) : input
  const rings = footprint(shape)
  const positions: number[] = [],
    indices: number[] = [],
    faces: number[][][] = []
  const layer = (key: 'p' | 'cap', z: number) =>
    rings.map((r) => r[key].map((v) => positions.push(v.x, v.y, z) / 3 - 1))
  const bottom = layer('cap', 0),
    top = layer('cap', shape.depth)
  faces.push(
    bottom.map((loop) => loop.slice().reverse()),
    top,
  )
  const layers = [bottom]
  if (shape.bevel) layers.push(layer('p', shape.bevel), layer('p', shape.depth - shape.bevel))
  layers.push(top)
  for (let k = 1; k < layers.length; k++)
    layers[k - 1].forEach((a, r) => {
      const b = layers[k][r]
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length
        faces.push([[a[i], a[j], b[j], b[i]]])
        indices.push(a[i], a[j], b[j], a[i], b[j], b[i])
      }
    })
  const lo = bottom.flat(),
    hi = top.flat()
  const caps = rings.map((r) => r.cap)
  const points = caps.flat()
  // A nearly collinear bridge may collapse when normalized for the mesh.
  const normalized = new Float32Array(assetGeometry({ positions, indices: [] }).positions)
  const encoded = lo.map((i) => new Vector2(normalized[3 * i], normalized[3 * i + 1]))
  // Retry with a different sweep direction if aligned holes merge bridge edges.
  for (const angle of [0, 0.413, 1.17]) {
    const [outer, ...holes] = angle
      ? caps.map((l) => l.map((v) => v.clone().rotateAround(new Vector2(), angle)))
      : caps
    const triangles = ShapeUtils.triangulateShape(outer, holes)
    if (
      triangles.length !== lo.length + 2 * holes.length - 2 ||
      triangles.some(([a, b, c]) =>
        [points, encoded].some((p) => difference(p[b], p[a]).cross(difference(p[c], p[a])) <= 0),
      )
    )
      continue
    for (const [a, b, c] of triangles) indices.push(lo[c], lo[b], lo[a], hi[a], hi[b], hi[c])
    return { positions, indices, faces }
  }
  throw new Error('Could not triangulate polygon')
}

type Section = { center: Vector3; u: Vector3; v: Vector3 }
function sections({ path, radius, caps }: z.output<typeof sweep>) {
  requireShape(path.length >= 2 && path.length <= 128, 'Expected 2–128 path points')
  requireShape(
    typeof radius === 'number' || radius.length === path.length,
    'Expected one radius pair per path point',
  )
  const p = path.map((v) => new Vector3(...v))
  const closed = p[0].distanceTo(p.at(-1)!) < 1e-9
  if (closed) {
    requireShape(!caps?.includes('round'), 'Closed sweep cannot have round caps')
    requireShape(p.length >= 4, 'Closed sweep needs three distinct points')
    if (typeof radius !== 'number') {
      requireShape(
        radius.every(([a, b]) => a === b) && radius[0][0] === radius.at(-1)![0],
        'Closed sweep needs circular radii with matching endpoints',
      )
    }
    p[p.length - 1] = p[0]
  }
  const directions = p.slice(1).map((b, i) => {
    const delta = b.clone().sub(p[i])
    requireShape(delta.length() >= 0.0001, 'Repeated path point')
    return delta.normalize()
  })
  let tangent = closed ? directions.at(-1)! : directions[0]
  let u = new Vector3(0, 0, 1)
  if (Math.abs(tangent.z) > 0.9) u.set(1, 0, 0)
  u.cross(tangent).normalize()
  if (typeof radius === 'number') u.multiplyScalar(radius)
  let v = tangent.clone().cross(u)
  const startU = u.clone()
  const rings = p.map((center, i) => {
    const next = directions[i] ?? (closed ? directions[0] : tangent)
    const plane = tangent.clone().add(next).normalize()
    const cosine = plane.dot(tangent)
    requireShape(cosine > 0.05, 'Path reverses too sharply')
    // Cut the incoming cylinder by the joint bisector plane. Parallel
    // transport puts the same ellipse on the outgoing cylinder.
    const project = (a: Vector3) => a.clone().addScaledVector(tangent, -a.dot(plane) / cosine)
    const ring = { center, u: project(u), v: project(v) }
    if (typeof radius !== 'number') {
      ring.u.multiplyScalar(radius[i][0])
      ring.v.multiplyScalar(radius[i][1])
    }
    const rotation = new Quaternion().setFromUnitVectors(tangent, next)
    u = u.applyQuaternion(rotation)
    v = v.applyQuaternion(rotation)
    tangent = next
    return ring
  })
  // A cap is a half ellipsoid with axial depth equal to its smaller radius.
  const tips = new Map<Section, Vector3>()
  for (const [i, style] of (caps ?? []).entries()) {
    if (style !== 'round') continue
    const ring = i ? rings.at(-1)! : rings[0]
    const outward = i ? directions.at(-1)!.clone() : directions[0].clone().negate()
    tips.set(ring, outward.multiplyScalar(Math.min(ring.u.length(), ring.v.length())))
  }
  function extent(r: Section, axis: Vector3) {
    return Math.hypot(r.u.dot(axis), r.v.dot(axis))
  }
  // Support in the outward half-space includes the pole. In the opposite
  // direction the equator is the extremum. Adjacent spans are separated by
  // the joint bisector, whose inward side contains the entire outward cap.
  function support(r: Section, axis: Vector3, sign: number) {
    const tip = tips.get(r)
    const radial = extent(r, axis)
    return tip ? Math.hypot(radial, Math.max(0, sign * tip.dot(axis))) : radial
  }
  for (const [i, d] of directions.entries()) {
    const a = rings[i],
      b = rings[i + 1]
    requireShape(a.center.distanceTo(b.center) > extent(a, d) + extent(b, d), 'Tube too wide for bend')
    // A flared section can reach back through the neighboring miter even
    // when the centers and axial extents of this span appear separated.
    if (typeof radius !== 'number') {
      for (const [joint, other] of [
        [a, b],
        [b, a],
      ]) {
        const normal = joint.u.clone().cross(joint.v).normalize()
        const offset = other.center.clone().sub(joint.center)
        requireShape(
          Math.abs(offset.dot(normal)) > extent(other, normal),
          'Section crosses neighboring joint plane',
        )
      }
    }
    // Require a separating plane between nonadjacent spans. An ellipse
    // projects to center +/- extent, so this also bounds the faceted mesh.
    for (let j = 0; j < i - 1; j++) {
      if (closed && j === 0 && i === directions.length - 1) continue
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
          const low = (r: Section) => r.center.dot(axis) - support(r, axis, -1)
          const high = (r: Section) => r.center.dot(axis) + support(r, axis, 1)
          return (
            Math.max(high(a), high(b)) < Math.min(low(c), low(e)) ||
            Math.max(high(c), high(e)) < Math.min(low(a), low(b))
          )
        }),
        'Tube spans overlap or lack clearance',
      )
    }
  }
  // Parallel transport around a spatial loop can accumulate twist. Spread
  // the residual angle across the spans so the closing ring matches exactly.
  let twist = 0
  if (closed) {
    const axis = directions.at(-1)!
    const endU = rings.at(-1)!.u.clone().projectOnPlane(axis)
    twist = Math.atan2(endU.clone().cross(startU).dot(axis), endU.dot(startU))
    rings.pop()
  }
  return { rings, closed, twist, tips }
}

function capSteps(segments: number) {
  return Math.ceil(segments / 4)
}

function sweepRings(shape: z.output<typeof sweep>) {
  const { rings, closed, twist, tips } = sections(shape)
  const points = rings.map(({ center, u, v }, i) =>
    Array.from({ length: shape.segments }, (_, j) => {
      const angle = (2 * Math.PI * j) / shape.segments + (twist * i) / rings.length
      return center.clone().addScaledVector(u, Math.cos(angle)).addScaledVector(v, Math.sin(angle))
    }),
  )
  if (!closed) {
    const cap = (ring: Section, equator: Vector3[]) => {
      const tip = tips.get(ring)
      if (!tip) return [[ring.center]]
      const count = capSteps(shape.segments)
      return Array.from({ length: count }, (_, i) => {
        if (i === count - 1) return [ring.center.clone().add(tip)]
        const angle = (Math.PI * (i + 1)) / (2 * count)
        const center = ring.center.clone().addScaledVector(tip, Math.sin(angle))
        return equator.map((p) => p.clone().sub(ring.center).multiplyScalar(Math.cos(angle)).add(center))
      })
    }
    points.unshift(...cap(rings[0], points[0]).reverse())
    points.push(...cap(rings.at(-1)!, points.at(-1)!))
  }
  return { closed, points }
}

export const shapeSchema = z
  .discriminatedUnion('kind', [
    blend,
    lathe,
    extrude,
    plateSchema,
    sweep,
    heightfield,
    roundedBox,
    loft,
    groomShape,
    cutSchema.extend({ kind: z.literal('diamond') }),
  ])
  .superRefine((s, ctx) => {
    try {
      switch (s.kind) {
        case 'blend':
          blendGrid(s)
          break
        case 'lathe':
          profile(s)
          break
        case 'plate':
          plateProfile(s)
          break
        case 'extrude':
          footprint(s)
          break
        case 'sweep':
          sections(s)
          break
        case 'groom':
          groomSize(s)
          break
        case 'loft':
          loftSize(s)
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
  if (shape.kind === 'blend') return assetGeometry(blendGeometry(shape))
  if (shape.kind === 'diamond') {
    const { kind, ...cut } = shape
    return assetGeometry(cutGeometry(cut))
  }
  const { positions, indices }: Geometry =
    shape.kind === 'groom'
      ? groomMesh(shape)
      : shape.kind === 'loft'
        ? loftMesh(shape)
        : { positions: [], indices: [] }
  const normals: number[] = []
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
    case 'heightfield': {
      const rows = shape.heights.length,
        cols = shape.heights[0].length
      const point = (x: number, y: number, z: number) =>
        vertex(new Vector3(x / (cols - 1), y / (rows - 1), z))
      shape.heights.forEach((row, y) =>
        row.forEach((z, x) => {
          const d = point(x, y, z)
          if (!x || !y) return
          const a = d - cols - 1,
            b = d - cols,
            c = d - 1
          if (shape.diagonal === 'rising') indices.push(a, b, d, a, d, c)
          else indices.push(a, b, c, b, d, c)
        }),
      )
      // Walk the top perimeter counterclockwise. Reuse each boundary
      // edge for the walls and fan the bottom to avoid T-junctions.
      const rim: number[] = []
      for (let x = 0; x < cols; x++) rim.push(x)
      for (let y = 1; y < rows; y++) rim.push((y + 1) * cols - 1)
      for (let x = cols - 2; x >= 0; x--) rim.push((rows - 1) * cols + x)
      for (let y = rows - 2; y > 0; y--) rim.push(y * cols)
      const base = rim.map((i) => point(i % cols, Math.floor(i / cols), 0))
      const center = vertex(new Vector3(0.5, 0.5, 0))
      rim.forEach((a, i) => {
        const j = (i + 1) % rim.length
        indices.push(a, base[i], base[j], a, base[j], rim[j], center, base[j], base[i])
      })
      break
    }
    case 'lathe': {
      const p = profile(shape)
      let prev: number[] = [],
        first: number[] = []
      p.forEach((a, i) => {
        const before = difference(a, p[(i + p.length - 1) % p.length]).normalize()
        const after = difference(p[(i + 1) % p.length], a).normalize()
        const t = before.add(after).normalize()
        const ring =
          a.x === 0
            ? [vertex(new Vector3(0, 0, a.y), new Vector3(0, 0, i ? 1 : -1))]
            : circle(shape.segments, (x, y) =>
                vertex(new Vector3(a.x * x, a.x * y, a.y), new Vector3(t.y * x, t.y * y, -t.x)),
              )
        if (i) bridge(prev, ring)
        else first = ring
        prev = ring
      })
      if (shape.closed) bridge(prev, first)
      break
    }
    case 'plate':
    case 'extrude': {
      const mesh = extrusionTopology(shape)
      positions.push(...mesh.positions)
      indices.push(...mesh.indices)
      break
    }
    case 'sweep': {
      const { closed, points } = sweepRings(shape)
      const loops = points.map((ring) => ring.map((p) => vertex(p)))
      for (let i = 1; i < loops.length; i++) bridge(loops[i - 1], loops[i])
      if (closed) bridge(loops.at(-1)!, loops[0])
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
  const mesh: Geometry = { positions, indices, normals: normals.length ? normals : undefined }
  // Keep the height scale stable even when edits change the highest sample.
  if (shape.kind === 'groom') mesh.reference = shape.reference
  if (shape.kind === 'heightfield') mesh.reference = { min: [0, 0, 0], extent: [1, 1, 1] }
  const result = assetGeometry(
    'creaseAngle' in shape && shape.creaseAngle !== undefined
      ? recomputeNormals(mesh, shape.creaseAngle)
      : mesh,
  )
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

// Preserve the authored world path when the scene normalizes a sweep.
export function sweepPlacement(shape: z.output<typeof sweep>) {
  const points = sweepRings(shape).points.flatMap((ring) => ring.flatMap((p) => p.toArray()))
  return assetPlacement(points)
}

// Cut only after normal generation. Keep the coordinate system of the full
// sweep, but omit unused vertices so bounds and visibility remain local.
export function sweepSlice(
  shape: z.output<typeof sweep>,
  source: Geometry,
  [start, end]: [number, number],
): Geometry {
  const spans = shape.path.length - 1
  requireShape(start < end && end <= spans, 'Invalid sweep span range')
  if (start === 0 && end === spans) return source
  const stride = 6 * shape.segments
  // Each cap contains a fan and, for a rounded end, latitude strips.
  const cap =
    source.indices.length === spans * stride
      ? 0
      : stride * (shape.caps?.[0] === 'round' ? capSteps(shape.segments) - 0.5 : 0.5)
  const from = start === 0 ? 0 : cap + start * stride
  const to = end === spans ? source.indices.length : cap + end * stride
  const positions: number[] = [],
    normals: number[] = []
  const used = new Map<number, number>()
  const indices = source.indices.slice(from, to).map((index) => {
    const existing = used.get(index)
    if (existing !== undefined) return existing
    const local = used.size
    used.set(index, local)
    for (let i = 3 * index; i < 3 * index + 3; i++) {
      positions.push(source.positions[i])
      normals.push(source.normals![i])
    }
    return local
  })
  return { positions, indices, normals }
}
