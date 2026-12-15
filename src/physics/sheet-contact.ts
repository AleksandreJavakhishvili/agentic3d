import { fixedBatch, embeddedRigid } from './rigid-runtime.js'
import { Vector3 } from 'three'
import { lowerBound, surface, split, refit, type Tree, type Face } from '../triangle-tree.js'
import { edgeKey } from '../mesh.js'

export type Particle = { x: Vector3; old: Vector3; v: Vector3; w: number }

// A shared vertex or edge only needs one owner for testing against another
// surface. Its owner's bounds always contain the feature.
export function collisionMesh(
  points: Particle[],
  indices: Uint32Array,
  name: string,
  selfCollision = false,
) {
  const root = surface({ points: points.map((p) => p.x), indices }, name)
  const seen = new Set<number>(),
    edges = new Set<number>()
  // Exclude incident and one-ring features so a hinge does not repel
  // its own vertices. Feature owners alone do not identify adjacency.
  const neighbors = new Map<Particle, Set<Particle>>()
  if (selfCollision) for (const p of points) neighbors.set(p, new Set([p]))
  const features = root.faces.map(({ number }) => {
    const vertices = [],
      segments = []
    for (let i = 0; i < 3; i++) {
      const a = indices[3 * number + i],
        b = indices[3 * number + ((i + 1) % 3)]
      const key = edgeKey(a, b)
      if (selfCollision) {
        neighbors.get(points[a])!.add(points[b])
        neighbors.get(points[b])!.add(points[a])
      }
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
  // Cache only nonlocal candidate pairs. If each vertex moves by at
  // most half the padding, no two features can close by more than it.
  const cache = selfCollision
    ? {
        points,
        rest: points.map((p) => p.x.clone()),
        padding: 0,
        pairs: [] as { x: Face; y: Face; forward: number; backward: number }[],
        overflow: false,
      }
    : undefined
  return {
    cache,
    neighbors,
    size: points.length,
    mobile: points.some((p) => p.w > 0),
    root,
    features,
    update: () => refit(root),
  }
}
type Mesh = ReturnType<typeof collisionMesh>

export function sheetContacts(module = embeddedRigid()) {
  const delta = new Vector3(),
    nearest = new Vector3(),
    weights = new Vector3()
  const u = new Vector3(),
    v = new Vector3(),
    offset = new Vector3()
  const initialNormal = new Vector3()
  let side = 0,
    gap = 0
  const header = 13,
    stride = 12,
    record = 15,
    page = 256
  let batch: ReturnType<typeof fixedBatch> | undefined
  let capacity = 0,
    offsetRows = 0,
    count = 0
  const ids = new Map<Particle, number>()
  let packet: Float64Array
  // Register only particles touched by the narrow phase. The last word of
  // each row belongs to Rust's reduction order, independent of particle ID.
  function id(p: Particle) {
    const known = ids.get(p)
    if (known !== undefined) return known
    const index = ids.size
    ids.set(p, index)
    const at = header + stride * index
    p.old.toArray(packet, at)
    packet[at + 3] = p.w
    packet.fill(0, at + 4, at + 11)
    return index
  }
  function flush(final: boolean) {
    packet[1] = ids.size
    packet[2] = count
    packet[7] = Number(final)
    const result = batch!.run()
    if (result < 0) throw Error('Invalid cloth response batch')
    packet = batch!.packet
    count = 0
    if (!final || !result) return
    for (const [p, index] of ids) {
      const at = header + index * stride,
        step = packet[at + 10]
      if (!step) continue
      p.x.addScaledVector(delta.fromArray(packet, at + 4), step)
      p.old.addScaledVector(delta.fromArray(packet, at + 7), step)
    }
  }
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
    if (count === page) flush(false)
    const at = offsetRows + count++ * record
    packet[at] = id(a)
    packet[at + 1] = id(b)
    packet[at + 2] = id(c)
    packet[at + 3] = id(d)
    packet[at + 4] = i
    packet[at + 5] = j
    packet[at + 6] = k
    packet[at + 7] = l
    delta.toArray(packet, at + 8)
    initialNormal.toArray(packet, at + 11)
    packet[at + 14] = side
  }
  function inspect(x: Face, y: Face, left: Mesh, right: Mesh, edges: boolean, mask: number) {
    const first = left.features[x.number],
      second = right.features[y.number]
    const [a, b, c] = second.face
    const limit = (gap + 1e-8) ** 2
    let bit = 0
    for (const p of first.vertices) {
      if (!(mask & (1 << bit++))) continue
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
        if (!(mask & (1 << bit++))) continue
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
  // Each direction has at most three vertices and nine edge pairs.
  // Cache the surviving tests in the same order as inspect().
  function featureMask(mesh: Mesh, x: Face, y: Face, edges: boolean) {
    const first = mesh.features[x.number],
      second = mesh.features[y.number]
    const [a, b, c] = second.face
    let mask = 0,
      bit = 0
    const limit = (2 * gap + 1e-8) ** 2
    for (const p of first.vertices) {
      const near = mesh.neighbors.get(p)!
      if (
        !near.has(a) &&
        !near.has(b) &&
        !near.has(c) &&
        y.triangle.closestPointToPoint(p.x, nearest).distanceToSquared(p.x) <= limit
      )
        mask |= 1 << bit
      bit++
    }
    if (edges)
      for (const { a: p, b: q } of first.segments)
        for (const { a: r, b: s } of second.segments) {
          const pn = mesh.neighbors.get(p)!,
            qn = mesh.neighbors.get(q)!
          if (!pn.has(r) && !pn.has(s) && !qn.has(r) && !qn.has(s)) mask |= 1 << bit
          bit++
        }
    return mask
  }
  function pair(x: Face, y: Face, left: Mesh, right: Mesh, forward: number, backward: number) {
    x.triangle.getNormal(initialNormal)
    if (forward) {
      side = 0
      inspect(x, y, left, right, true, forward)
    }
    if (backward) {
      side = 1
      inspect(y, x, right, left, false, backward)
    }
  }
  function visit(a: Tree, b: Tree, left: Mesh, right: Mesh) {
    // A self-pair descends into the two diagonal blocks and visits
    // the off-diagonal block once. Never collide a face with itself.
    if (a === b) {
      if (a.faces.length === 1) return
      const [lo, hi] = split(a)
      visit(lo, lo, left, right)
      visit(lo, hi, left, right)
      visit(hi, hi, left, right)
      return
    }
    const cache = left === right ? left.cache : undefined
    if (lowerBound(a.bounds, b.bounds) > (gap + (cache?.padding ?? 0) + 1e-8) ** 2) return
    if (a.faces.length === 1 && b.faces.length === 1) {
      const x = a.faces[0],
        y = b.faces[0]
      if (!cache) return pair(x, y, left, right, -1, -1)
      const forward = featureMask(left, x, y, true),
        backward = featureMask(left, y, x, false)
      if (!forward && !backward) return
      if (cache.pairs.length < 32 * left.features.length) cache.pairs.push({ x, y, forward, backward })
      else cache.overflow = true
      pair(x, y, left, right, forward, backward)
    } else if (a.faces.length >= b.faces.length) {
      for (const child of split(a)) visit(child, b, left, right)
    } else for (const child of split(b)) visit(a, child, left, right)
  }
  return (a: Mesh, b: Mesh, radius: number, friction: number, otherFriction = friction) => {
    gap = radius
    count = 0
    ids.clear()
    const size = a === b ? a.size : a.size + b.size
    if (!batch || size > capacity) {
      capacity = size
      offsetRows = header + capacity * stride
      batch = fixedBatch('sheet_v1', offsetRows + page * record, module)
    }
    packet = batch.packet
    packet.fill(0, 0, header)
    packet[0] = capacity
    packet[3] = gap
    packet[4] = friction
    packet[5] = otherFriction
    packet[6] = Number(a.mobile && b.mobile)
    const cache = a === b ? a.cache : undefined
    if (cache) {
      const { points, rest, pairs, padding } = cache
      if (
        !cache.overflow &&
        padding === gap &&
        points.every((p, i) => p.x.distanceToSquared(rest[i]) <= (padding * padding) / 4)
      ) {
        for (const { x, y, forward, backward } of pairs) pair(x, y, a, b, forward, backward)
      } else {
        pairs.length = 0
        cache.padding = gap
        cache.overflow = false
        points.forEach((p, i) => rest[i].copy(p.x))
        a.update()
        visit(a.root, b.root, a, b)
      }
    } else visit(a.root, b.root, a, b)
    if (!count) return false
    flush(true)
    return true
  }
}
