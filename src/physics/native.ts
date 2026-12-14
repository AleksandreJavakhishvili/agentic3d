import { Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsBackend, PhysicsInput } from '../physics.js'

type Instance = PhysicsInput['instances'][number]
function makeBody(instance: Instance) {
  const { center, position, rotation, half, config } = instance
  const radius = config.shape === 'sphere' ? Math.max(half.x, half.y, half.z) : 0
  const dynamic = config.type === 'dynamic'
  const invMass = dynamic ? 1 / config.mass : 0
  return {
    instance,
    enabled: true,
    radius,
    invMass,
    travel: new Vector3(),
    invInertia: dynamic ? (2.5 * invMass) / (radius * radius) : 0,
    position: center.clone().applyQuaternion(rotation).add(position),
    orientation: rotation.clone(),
    inverse: rotation.clone().invert(),
    velocity: dynamic ? new Vector3(...config.velocity) : new Vector3(),
    spin: dynamic ? new Vector3(...config.angularVelocity) : new Vector3(),
  }
}
type Body = ReturnType<typeof makeBody>
type Contact = { n: Vector3; overlap: number }

// In cylinder space, the side and cap distances are negative inside the solid.
function cylinderContact(n: Vector3, radius: number, cylinder: Body): Contact | undefined {
  const h = cylinder.instance.half
  const radial = Math.hypot(n.x, n.y)
  const side = radial - Math.max(h.x, h.y)
  const cap = Math.abs(n.z) - h.z
  const rim = side > 0 && cap > 0
  const distance = rim ? Math.hypot(side, cap) : Math.max(side, cap)
  if (distance > radius + 1e-8) return

  // Outside both limits the closest point is on the rim. Otherwise use
  // the nearest surface, including for a center embedded in the solid.
  const sign = n.z < 0 ? -1 : 1
  if (!rim && cap >= side) {
    n.set(0, 0, sign)
  } else {
    if (radial > 1e-12) n.set(n.x / radial, n.y / radial, 0)
    else n.set(1, 0, 0)
    if (rim)
      n.multiplyScalar(side)
        .setZ(sign * cap)
        .divideScalar(distance)
  }
  return { n: n.applyQuaternion(cylinder.orientation), overlap: radius - distance }
}

// Always orient the normal from B toward the dynamic sphere A.
function contact(a: Body, b: Body): Contact | undefined {
  const n = a.position.clone().sub(b.position)
  if (b.radius) {
    const r = a.radius + b.radius
    if (n.lengthSq() > (r + 1e-8) ** 2) return
    const d = n.length()
    return { n: d > 1e-12 ? n.divideScalar(d) : n.set(1, 0, 0), overlap: r - d }
  }
  const h = b.instance.half
  n.applyQuaternion(b.inverse)
  if (b.instance.config.shape === 'cylinder') return cylinderContact(n, a.radius, b)
  const nearest = n.clone().clamp(h.clone().negate(), h)
  n.sub(nearest)
  if (n.lengthSq() > (a.radius + 1e-8) ** 2) return
  const d = n.length()
  if (d > 1e-12) return { n: n.divideScalar(d).applyQuaternion(b.orientation), overlap: a.radius - d }
  // A center inside a box must leave through its closest face.
  let axis = 0,
    gap = Infinity
  for (let i = 0; i < 3; i++) {
    const distance = h.getComponent(i) - Math.abs(nearest.getComponent(i))
    if (distance < gap) {
      axis = i
      gap = distance
    }
  }
  n.set(0, 0, 0).setComponent(axis, nearest.getComponent(axis) < 0 ? -1 : 1)
  return { n: n.applyQuaternion(b.orientation), overlap: a.radius + gap }
}
function resolve(a: Body, b: Body, { n, overlap }: Contact, bounceThreshold: number) {
  const inv = a.invMass + b.invMass
  const relative = a.velocity.clone().sub(b.velocity)
  // A rotating obstacle moves at the contact point even if its origin is fixed.
  if (b.instance.drive) {
    const arm = a.position.clone().sub(b.position).addScaledVector(n, -a.radius)
    relative.sub(b.spin.clone().cross(arm))
  }
  const vn = relative.dot(n)
  const elasticity =
    -vn > bounceThreshold ? (a.instance.config.restitution + b.instance.config.restitution) / 2 : 0
  // Return the normal travel after impact. Exact for constant-speed planar
  // hits, approximate for glancing hits. Never reflect initial penetration.
  const approach = b.travel.dot(n) - a.travel.dot(n)
  const depth = Math.max(0, overlap)
  const rebound = approach >= depth - 1e-9 ? depth * elasticity : 0
  const correction = (depth + rebound) / inv
  a.position.addScaledVector(n, correction * a.invMass)
  b.position.addScaledVector(n, -correction * b.invMass)
  if (vn >= 0) return
  const impulse = (-(1 + elasticity) * vn) / inv
  a.velocity.addScaledVector(n, impulse * a.invMass)
  b.velocity.addScaledVector(n, -impulse * b.invMass)
  // Tangential contact velocity includes angular motion at the surface.
  const armA = n.clone().multiplyScalar(-a.radius),
    armB = n.clone().multiplyScalar(b.radius)
  const tangent = relative.addScaledVector(n, -vn).add(a.spin.clone().cross(armA))
  if (!b.instance.drive) tangent.sub(b.spin.clone().cross(armB))
  const speed = tangent.length()
  if (speed < 1e-10) return
  const mu = (a.instance.config.friction + b.instance.config.friction) / 2
  const effective = inv + a.radius * a.radius * a.invInertia + b.radius * b.radius * b.invInertia
  tangent.multiplyScalar(-Math.min(speed / effective, mu * impulse) / speed)
  a.velocity.addScaledVector(tangent, a.invMass)
  b.velocity.addScaledVector(tangent, -b.invMass)
  a.spin.addScaledVector(armA.cross(tangent), a.invInertia)
  b.spin.addScaledVector(armB.cross(tangent), -b.invInertia)
}

function transform(body: Body) {
  if (!body.invMass && !body.instance.drive) return body.instance.matrix.slice()
  const { center, scale } = body.instance
  const origin = body.position.clone().sub(center.clone().applyQuaternion(body.orientation))
  return new Matrix4().compose(origin, body.orientation, scale).toArray()
}

export const backend: PhysicsBackend = {
  name: 'agentic3d-spheres-v1',
  async create({ instances, gravity, dt }) {
    const bodies = instances.map(makeBody),
      moving = bodies.filter((b) => b.invMass)
    const fixed = bodies.filter((b) => !b.invMass)
    const driven = fixed.filter((b) => b.instance.drive)
    const g = new Vector3(...gravity)
    const contacts = new Map<number, [string, string]>()
    function integrate(h: number) {
      for (const b of moving) {
        if (!b.enabled) continue
        b.travel
          .copy(b.velocity)
          .multiplyScalar(h)
          .addScaledVector(g, h * h * 0.5)
        b.position.add(b.travel)
        b.velocity.addScaledVector(g, h)
        const speed = b.spin.length()
        if (speed > 0) {
          const delta = new Quaternion().setFromAxisAngle(b.spin.clone().divideScalar(speed), speed * h)
          b.orientation.premultiply(delta).normalize()
        }
      }
      const threshold = 2 * g.length() * h
      for (let pass = 0; pass < 6; pass++) {
        let penetrations = false
        for (let i = 0; i < moving.length; i++) {
          const a = moving[i]
          if (!a.enabled) continue
          const pair = (b: Body, index: number) => {
            if (!b.enabled) return
            const c = contact(a, b)
            if (!c) return
            const key = i * bodies.length + index
            if (!contacts.has(key))
              contacts.set(key, [a.instance.name, b.instance.name].sort() as [string, string])
            if (c.overlap > 1e-7) penetrations = true
            resolve(a, b, c, threshold)
          }
          for (let j = 0; j < fixed.length; j++) pair(fixed[j], moving.length + j)
          for (let j = i + 1; j < moving.length; j++) pair(moving[j], j)
        }
        if (!penetrations) break
      }
    }
    return {
      impulse(i, delta) {
        const b = bodies[i]
        b.velocity.addScaledVector(new Vector3(...delta), b.invMass)
      },
      reset(i) {
        const b = bodies[i]
        Object.assign(b, makeBody(b.instance), { enabled: b.enabled })
      },
      enable(i, enabled) {
        bodies[i].enabled = enabled
      },
      step(seconds) {
        contacts.clear()
        const paths = driven.map((b) => {
          const target = b.instance.drive!(seconds)
          const start = b.orientation.clone()
          const delta = target.rotation.clone().multiply(start.clone().invert())
          // Use the short arc between consecutive ticks, including loop seams.
          const axis = new Vector3(delta.x, delta.y, delta.z)
          const angle = 2 * Math.atan2(axis.length(), Math.abs(delta.w))
          b.spin
            .copy(axis)
            .normalize()
            .multiplyScalar((delta.w < 0 ? -angle : angle) / dt)
          const distance = b.position.distanceTo(
            target.position.clone().add(b.instance.center.clone().applyQuaternion(target.rotation)),
          )
          const sweep = distance + angle * (b.instance.half.length() + b.instance.center.length())
          const origin = b.position.clone().sub(b.instance.center.clone().applyQuaternion(start))
          return { b, target, start, origin, sweep }
        })
        const obstacleTravel = paths.reduce((d, p) => (p.b.enabled ? Math.max(d, p.sweep) : d), 0)
        let count = 1
        for (const b of moving) {
          if (!b.enabled) continue
          const config = b.instance.config
          if (config.type === 'dynamic' && config.ccd) {
            const travel = (b.velocity.length() + g.length() * dt) * dt + obstacleTravel
            count = Math.max(count, Math.ceil(travel / (0.35 * b.radius)))
          }
        }
        if (count > 512)
          throw Error('Native motion requires more than 512 subdivisions. Reduce dt or speed.')
        const h = dt / count
        for (let i = 1; i <= count; i++) {
          for (const { b, target, start, origin } of paths) {
            const u = i / count
            b.orientation.slerpQuaternions(start, target.rotation, u)
            b.inverse.copy(b.orientation).invert()
            b.travel.copy(b.position).negate()
            b.position
              .copy(b.instance.center)
              .applyQuaternion(b.orientation)
              .add(origin.clone().lerp(target.position, u))
            b.travel.add(b.position)
            b.velocity.copy(b.travel).divideScalar(h)
          }
          integrate(h)
        }
      },
      contacts: () => [...contacts.values()].sort().map(([a, b]): [string, string] => [a, b]),
      transforms: () => Object.fromEntries(bodies.map((b) => [b.instance.name, transform(b)])),
      free() {
        contacts.clear()
      },
    }
  },
}
