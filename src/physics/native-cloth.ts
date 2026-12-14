import { Box3, Quaternion, Triangle, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { Body } from './native.js'
import { torque } from './impulse.js'
import { canCollide } from './layers.js'
import { edgeKey, nextCorner } from '../mesh.js'

type Sheet = PhysicsInput['cloth'][number]
type Particle = { x: Vector3; old: Vector3; v: Vector3; w: number }
type Hit = { n: Vector3; overlap: number }
type Probe = (p: Vector3, radius: number, body: Body) => Hit | undefined

// Extended position based dynamics. Each unique mesh edge carries a
// stretch constraint. Opposite corners across a hinge resist folding.
function fabric({ indices, positions, config }: Sheet) {
  const count = positions.length / 3
  const points: Particle[] = Array.from({ length: count }, (_, i) => {
    const x = new Vector3().fromArray(positions, 3 * i)
    return { x, old: x.clone(), v: new Vector3(), w: count / config.mass }
  })
  for (const i of config.pins) points[i].w = 0
  const links: { a: Particle; b: Particle; length: number; compliance: number; lambda: number }[] = []
  const hinges = new Map<number, number>()
  function link(i: number, j: number, k: number) {
    const a = points[i],
      b = points[j]
    if (a.w + b.w > 0) links.push({ a, b, length: a.x.distanceTo(b.x), compliance: 1 / k, lambda: 0 })
  }
  const faces = []
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i],
      b = indices[nextCorner(i)],
      c = indices[nextCorner(nextCorner(i))]
    if (i % 3 === 0) faces.push([points[a], points[b], points[c]])
    const key = edgeKey(a, b)
    const opposite = hinges.get(key)
    if (opposite === undefined) {
      hinges.set(key, c)
      link(a, b, 180)
    } else link(c, opposite, 12)
  }
  const delta = new Vector3()
  function relax(h: number, reverse: boolean) {
    for (let i = 0; i < links.length; i++) {
      const row = links[reverse ? links.length - 1 - i : i]
      const { a, b } = row
      delta.subVectors(a.x, b.x)
      const d = delta.length()
      if (d < 1e-12) continue
      const alpha = row.compliance / (h * h)
      const correction = (row.length - d - alpha * row.lambda) / (a.w + b.w + alpha)
      row.lambda += correction
      a.x.addScaledVector(delta, (a.w * correction) / d)
      b.x.addScaledVector(delta, (-b.w * correction) / d)
    }
  }
  return { points, faces, links, relax }
}

// Apply a position impulse at a world-space lever arm. The velocity
// change must also reach subsequent rigid integration and contact solves.
function push(body: Body, arm: Vector3, axis: Vector3, amount: number, h: number) {
  if (!body.invMass) return
  body.position.addScaledVector(axis, amount * body.invMass)
  body.velocity.addScaledVector(axis, (amount * body.invMass) / h)
  const angular = torque(body, new Vector3().crossVectors(arm, axis)).multiplyScalar(amount)
  body.spin.addScaledVector(angular, 1 / h)
  const angle = angular.length()
  if (angle) {
    body.orientation
      .premultiply(new Quaternion().setFromAxisAngle(angular.divideScalar(angle), angle))
      .normalize()
    body.inverse.copy(body.orientation).invert()
  }
}
function effective(body: Body, arm: Vector3, axis: Vector3) {
  if (!body.invMass) return 0
  const moment = new Vector3().crossVectors(arm, axis)
  return body.invMass + moment.dot(torque(body, moment))
}

export function nativeCloth(sheet: Sheet, bodies: Body[], probe: Probe) {
  let groups = sheet.groups
  const { config, positions } = sheet
  const { points, links, faces, relax } = fabric(sheet)
  const mounts = Object.entries(config.attachments ?? {}).flatMap(([name, ids]) => {
    const body = bodies.find((b) => b.instance.name === name)!
    return ids.map((i) => ({
      p: points[i],
      body,
      local: points[i].x.clone().sub(body.position).applyQuaternion(body.inverse),
    }))
  })
  const difference = new Vector3(),
    arm = new Vector3(),
    tangent = new Vector3()
  const tri = new Triangle(),
    nearest = new Vector3(),
    weights = new Vector3(),
    normal = new Vector3()
  const bounds = new Box3()
  const one = [points[0]]
  const bary = [1, 0, 0]
  const touched = new Set<string>()
  // Positive impulses move the sheet along the normal. Barycentric
  // coefficients distribute equal and opposite reactions at face contacts.
  function project(body: Body, vertices: Particle[], n: Vector3, depth: number, h: number) {
    touched.add(body.instance.name)
    if (depth <= 0) return
    let w = 0
    for (let i = 0; i < vertices.length; i++) w += vertices[i].w * bary[i] ** 2
    const mass = w + effective(body, arm, n)
    if (!mass) return
    function apply(axis: Vector3, value: number) {
      for (let i = 0; i < vertices.length; i++)
        vertices[i].x.addScaledVector(axis, vertices[i].w * bary[i] * value)
      push(body, arm, axis, -value, h)
    }
    const lambda = depth / mass
    apply(n, lambda)
    const mu = (body.instance.config.friction + config.friction) * 0.5
    if (!mu) return
    tangent.crossVectors(body.spin, arm).add(body.velocity).multiplyScalar(h)
    for (let i = 0; i < vertices.length; i++)
      tangent.addScaledVector(difference.subVectors(vertices[i].x, vertices[i].old), -bary[i])
    tangent.projectOnPlane(n)
    const length = tangent.length()
    if (length < 1e-12) return
    tangent.divideScalar(length)
    apply(tangent, Math.min(mu * lambda, length / (w + effective(body, arm, tangent))))
  }
  function contacts(body: Body, h: number) {
    const r = body.radius + config.radius
    if (bounds.distanceToPoint(body.position) > body.bound + config.radius) return
    if (!body.radius) {
      for (const p of points) {
        const half = body.instance.half
        difference.subVectors(p.x, body.position).applyQuaternion(body.inverse)
        if (
          Math.abs(difference.x) > half.x + config.radius ||
          Math.abs(difference.y) > half.y + config.radius ||
          Math.abs(difference.z) > half.z + config.radius
        )
          continue
        const hit = probe(p.x, config.radius, body)
        if (!hit) continue
        arm.subVectors(p.x, body.position).addScaledVector(hit.n, -config.radius)
        one[0] = p
        bary[0] = 1
        project(body, one, hit.n, hit.overlap, h)
      }
      return
    }
    for (const face of faces) {
      const [a, b, c] = face
      tri.a = a.x
      tri.b = b.x
      tri.c = c.x
      tri.closestPointToPoint(body.position, nearest)
      normal.subVectors(nearest, body.position)
      const d = normal.length()
      if (d > r + 1e-8 || !tri.getBarycoord(nearest, weights)) continue
      if (d > 1e-10) normal.divideScalar(d)
      else tri.getNormal(normal)
      arm.copy(normal).multiplyScalar(body.radius)
      weights.toArray(bary)
      project(body, face, normal, r - d, h)
    }
  }
  function step(h: number, gravity: Vector3) {
    touched.clear()
    const damping = Math.exp(-config.damping * h)
    for (const p of points) {
      if (!p.w) continue
      p.old.copy(p.x)
      p.v.multiplyScalar(damping).addScaledVector(gravity, h / 2)
      p.x.addScaledVector(p.v, h)
    }
    for (const row of links) row.lambda = 0
    const active = bodies.filter((b) => b.enabled && canCollide(groups, b.groups))
    for (let pass = 0; pass < 8; pass++) {
      relax(h, !!(pass % 2))
      for (const { p, body, local } of mounts) {
        if (!body.enabled) continue
        arm.copy(local).applyQuaternion(body.orientation)
        difference.copy(body.position).add(arm).sub(p.x)
        const error = difference.length()
        if (error < 1e-12) continue
        difference.divideScalar(error)
        const amount = error / (p.w + effective(body, arm, difference))
        p.x.addScaledVector(difference, p.w * amount)
        push(body, arm, difference, -amount, h)
      }
      if (active.length) {
        bounds.makeEmpty()
        for (const p of points) bounds.expandByPoint(p.x)
        for (const body of active) contacts(body, h)
      }
    }
    for (const p of points)
      if (p.w)
        p.v
          .subVectors(p.x, p.old)
          .divideScalar(h)
          .addScaledVector(gravity, h / 2)
    return touched
  }
  return {
    step,
    setGroups(value: number) {
      groups = value
    },
    // Isolated cloth should not change when an excluded body triggers rigid CCD.
    coupled() {
      return (
        mounts.some(({ body }) => body.enabled && (body.invMass || body.instance.drive)) ||
        bodies.some((b) => b.enabled && (b.invMass || b.instance.drive) && canCollide(groups, b.groups))
      )
    },
    positions() {
      const out = new Float32Array(positions.length)
      for (let i = 0; i < points.length; i++) points[i].x.toArray(out, 3 * i)
      return out
    },
  }
}
