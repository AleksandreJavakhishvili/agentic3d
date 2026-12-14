import { Vector3 } from 'three'
import { lowerBound, surface, split, refit, type Tree, type Face } from '../triangle-tree.js'
import { edgeKey } from '../mesh.js'

export type Particle = { x: Vector3; old: Vector3; v: Vector3; w: number }

// A shared vertex or edge only needs one owner for testing against another
// surface. Its owner's bounds always contain the feature.
export function collisionMesh(points: Particle[], indices: Uint32Array, name: string) {
  const root = surface({ points: points.map((p) => p.x), indices }, name)
  const seen = new Set<number>(),
    edges = new Set<number>()
  const features = root.faces.map(({ number }) => {
    const vertices = [],
      segments = []
    for (let i = 0; i < 3; i++) {
      const a = indices[3 * number + i],
        b = indices[3 * number + ((i + 1) % 3)]
      const key = edgeKey(a, b)
      if (!seen.has(a)) vertices.push(points[a])
      if (!edges.has(key)) segments.push({ a: points[a], b: points[b] })
      seen.add(a)
      edges.add(key)
    }
    return {
      vertices,
      segments,
      face: [
        points[indices[3 * number]],
        points[indices[3 * number + 1]],
        points[indices[3 * number + 2]],
      ],
    }
  })
  return { mobile: points.some((p) => p.w > 0), root, features, update: () => refit(root) }
}
type Mesh = ReturnType<typeof collisionMesh>

export function sheetContacts() {
  const delta = new Vector3(),
    previous = new Vector3(),
    slip = new Vector3(),
    nearest = new Vector3(),
    weights = new Vector3()
  const u = new Vector3(),
    v = new Vector3(),
    offset = new Vector3()
  const particles: Particle[] = [],
    coeff: number[] = []
  // Accumulate simultaneous contacts before moving vertices. A shared
  // relaxation factor preserves equal and opposite impulses across the pair.
  type Correction = { sum: Vector3; prior: Vector3; weight: number }
  const corrections = new Map<Particle, Correction>()
  const pool: Correction[] = []
  let work = 0,
    overlap = 0
  const prior = new Vector3()
  const scale = [0, 0]
  const initialNormal = new Vector3()
  let side = 0
  let gap = 0,
    mu = 0,
    hit = false
  // One signed four-particle constraint covers both vertex-face and edge-edge.
  function project(
    a: Particle,
    b: Particle,
    c: Particle,
    d: Particle,
    i: number,
    j: number,
    k: number,
    l: number,
  ) {
    hit = true
    particles[0] = a
    particles[1] = b
    particles[2] = c
    particles[3] = d
    coeff[0] = i
    coeff[1] = j
    coeff[2] = k
    coeff[3] = l
    previous.set(0, 0, 0)
    let w = 0
    for (let t = 0; t < 4; t++) {
      previous.addScaledVector(particles[t].old, coeff[t])
      w += particles[t].w * coeff[t] ** 2
    }
    if (!w) return
    let distance = delta.length()
    if (distance < 1e-10) {
      if (previous.lengthSq() < 1e-20) {
        // Resolve initially coincident layers along the first face's
        // normal, with opposite signs for the two query directions.
        delta.copy(initialNormal).multiplyScalar(side === 0 ? -1 : 1)
      } else delta.copy(previous).normalize()
    } else {
      if (delta.dot(previous) < 0) distance = -distance
      delta.divideScalar(distance)
    }
    const depth = gap - distance
    if (depth <= 0) return
    slip
      .copy(previous)
      .projectOnPlane(delta)
      .clampLength(0, mu * depth)
    // Correct pre-existing overlap without converting it into launch speed.
    prior.copy(delta).multiplyScalar(Math.min(depth, Math.max(0, gap - previous.length())))
    overlap = Math.max(overlap, prior.length() / gap)
    delta.multiplyScalar(depth).add(slip)
    work += delta.lengthSq() / w
    for (let t = 0; t < 4; t++) {
      const p = particles[t],
        factor = (coeff[t] * p.w) / w
      if (!factor) continue
      let change = corrections.get(p)
      if (!change) {
        change = pool[corrections.size] ??= { sum: new Vector3(), prior: new Vector3(), weight: 0 }
        change.prior.set(0, 0, 0)
        change.sum.set(0, 0, 0)
        change.weight = 0
        corrections.set(p, change)
      }
      change.prior.addScaledVector(prior, factor)
      change.sum.addScaledVector(delta, factor)
      change.weight += Math.abs(factor)
      const owner = t < (i === 1 ? 1 : 2) ? side : 1 - side
      scale[owner] = Math.max(scale[owner], change.weight)
    }
  }
  function inspect(x: Face, y: Face, left: Mesh, right: Mesh, edges: boolean) {
    const first = left.features[x.number],
      second = right.features[y.number]
    const [a, b, c] = second.face
    const limit = (gap + 1e-8) ** 2
    for (const p of first.vertices) {
      y.triangle.closestPointToPoint(p.x, nearest)
      delta.subVectors(p.x, nearest)
      if (delta.lengthSq() <= limit && y.triangle.getBarycoord(nearest, weights))
        project(p, a, b, c, 1, -weights.x, -weights.y, -weights.z)
    }
    if (!edges) return
    // Interior minima of two segments. Parallel and endpoint minima are
    // already covered by the vertex projections above.
    for (const { a: p, b: q } of first.segments)
      for (const { a: r, b: s } of second.segments) {
        u.subVectors(q.x, p.x)
        v.subVectors(s.x, r.x)
        offset.subVectors(p.x, r.x)
        const uu = u.lengthSq(),
          vv = v.lengthSq(),
          uv = u.dot(v),
          denom = uu * vv - uv * uv
        if (denom <= 1e-12 * uu * vv) continue
        const du = offset.dot(u),
          dv = offset.dot(v)
        const t = (uv * dv - vv * du) / denom,
          f = (uu * dv - uv * du) / denom
        if (t <= 0 || t >= 1 || f <= 0 || f >= 1) continue
        delta.copy(offset).addScaledVector(u, t).addScaledVector(v, -f)
        if (delta.lengthSq() <= limit) project(p, q, r, s, 1 - t, t, f - 1, -f)
      }
  }
  function visit(a: Tree, b: Tree, left: Mesh, right: Mesh) {
    if (lowerBound(a.bounds, b.bounds) > (gap + 1e-8) ** 2) return
    if (a.faces.length === 1 && b.faces.length === 1) {
      a.faces[0].triangle.getNormal(initialNormal)
      side = 0
      inspect(a.faces[0], b.faces[0], left, right, true)
      side = 1
      inspect(b.faces[0], a.faces[0], right, left, false)
    } else if (a.faces.length >= b.faces.length) {
      for (const child of split(a)) visit(child, b, left, right)
    } else for (const child of split(b)) visit(a, child, left, right)
  }
  return (a: Mesh, b: Mesh, radius: number, friction: number) => {
    gap = radius
    mu = friction
    hit = false
    overlap = 0
    work = 0
    scale.fill(0)
    corrections.clear()
    visit(a.root, b.root, a, b)
    // On a fixed support each moving point may average its own contacts.
    // With two mobile sheets both sides must use the same scale.
    const shared = a.mobile && b.mobile
    // Minimize the quadratic constraint residual along the combined
    // correction. Limit the step when normals cancel in a dense patch.
    let norm = 0
    for (const [p, c] of corrections) norm += c.sum.lengthSq() / p.w
    const relaxation = norm ? Math.min(1, work / norm, (1.8 - 0.8 * overlap) / (scale[0] + scale[1])) : 0
    for (const [p, c] of corrections) {
      const step = shared ? relaxation : 1 / Math.max(1, c.weight)
      p.x.addScaledVector(c.sum, step)
      p.old.addScaledVector(c.prior, step)
    }
    return hit
  }
}
