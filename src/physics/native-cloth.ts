import { collisionMesh, sheetContacts, type Particle } from './sheet-contact.js'
import { Box3, Quaternion, Triangle, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { Body } from './native.js'
import { torque } from './impulse.js'
import { canCollide } from './layers.js'
import { edgeKey, nextCorner } from '../mesh.js'

type Sheet = PhysicsInput['cloth'][number]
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

function nativeCloth(sheet: Sheet, bodies: Body[], probe: Probe) {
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
  let active: Body[] = []
  function begin(h: number, gravity: Vector3) {
    touched.clear()
    const damping = Math.exp(-config.damping * h)
    for (const p of points) {
      if (!p.w) continue
      p.old.copy(p.x)
      p.v.multiplyScalar(damping).addScaledVector(gravity, h / 2)
      p.x.addScaledVector(p.v, h)
    }
    for (const row of links) row.lambda = 0
    active = bodies.filter((b) => b.enabled && canCollide(groups, b.groups))
  }
  function solve(pass: number, h: number) {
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
  function finish(h: number, gravity: Vector3) {
    for (const p of points)
      if (p.w)
        p.v
          .subVectors(p.x, p.old)
          .divideScalar(h)
          .addScaledVector(gravity, h / 2)
    return touched
  }
  let mesh: ReturnType<typeof collisionMesh> | undefined
  return {
    begin,
    solve,
    finish,
    config,
    name: sheet.name,
    get groups() {
      return groups
    },
    get mesh() {
      return (mesh ??= collisionMesh(points, sheet.indices, sheet.name, config.selfCollision))
    },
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

export function clothSystem(input: Sheet[], bodies: Body[], probe: Probe) {
  const layers = input.map((c) => nativeCloth(c, bodies, probe))
  const sheets = new Map(layers.map((s) => [s.name, s]))
  // Build ownership against the rest mesh, before any triangle can collapse.
  for (const layer of layers) if (layers.length > 1 || layer.config.selfCollision) void layer.mesh
  const selfContacts = new Set<string>()
  const collide = sheetContacts()
  const contacts = new Map<string, [string, string]>()
  function record(a: string, b: string) {
    contacts.set(a + ':' + b, a < b ? [a, b] : [b, a])
  }
  function step(h: number, g: Vector3, dt: number, last: boolean) {
    if (!layers.length) return
    if (h === dt) return advance(layers, h, g)
    // Only follow a rigid CCD subdivision if connected to a moving body,
    // including via a chain of mutually enabled sheets.
    const linked = new Set(layers.filter((s) => s.coupled()))
    for (const a of linked) for (const b of layers) if (canCollide(a.groups, b.groups)) linked.add(b)
    if (linked.size)
      advance(
        layers.filter((s) => linked.has(s)),
        h,
        g,
      )
    if (last && linked.size < layers.length)
      advance(
        layers.filter((s) => !linked.has(s)),
        dt,
        g,
      )
  }
  function advance(layers: ReturnType<typeof nativeCloth>[], h: number, g: Vector3) {
    for (const s of layers) s.begin(h, g)
    for (let pass = 0; pass < 8; pass++) {
      for (const s of layers) s.solve(pass, h)
      for (const s of layers) {
        if (layers.length < 2 && !s.config.selfCollision) continue
        if (layers.length > 1) s.mesh.update()
        if (s.config.selfCollision && collide(s.mesh, s.mesh, 2 * s.config.radius, s.config.friction)) {
          selfContacts.add(s.name)
        }
      }
      for (let i = 0; i < layers.length; i++)
        for (let j = i + 1; j < layers.length; j++) {
          const a = layers[i],
            b = layers[j]
          if (
            canCollide(a.groups, b.groups) &&
            collide(
              a.mesh,
              b.mesh,
              a.config.radius + b.config.radius,
              a.config.friction,
              b.config.friction,
            )
          )
            record(a.name, b.name)
        }
    }
    for (const s of layers) for (const name of s.finish(h, g)) record(s.name, name)
  }
  return { sheets, contacts, selfContacts, step }
}
