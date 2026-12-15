import { solverTime } from './solver-time.js'
import RAPIER from '@dimforge/rapier3d-compat'
import { Quaternion, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import type { ImpactSink, ImpactEvent } from './impact-log.js'

type Part = {
  body: RAPIER.RigidBody
  physical: RAPIER.Collider
  instance: PhysicsInput['instances'][number]
}

function track({ body, physical, instance }: Part) {
  const center = new Vector3(),
    velocity = new Vector3(),
    spin = new Vector3()
  const position = new Vector3(),
    rotation = new Quaternion()
  const offset = physical.translationWrtParent()!,
    local = physical.rotationWrtParent()!
  function readVelocity() {
    velocity.copy(body.linvel())
    spin.copy(body.angvel())
  }
  return {
    instance,
    physical,
    body,
    before() {
      rotation.copy(body.rotation()).normalize()
      position.copy(offset).applyQuaternion(rotation).add(body.translation())
      rotation.multiply(new Quaternion().copy(local)).normalize()
      center.copy(body.worldCom())
      readVelocity()
    },
    readVelocity,
    point(localPoint: RAPIER.Vector) {
      return new Vector3().copy(localPoint).applyQuaternion(rotation).add(position)
    },
    speedAt(point: Vector3) {
      return point.clone().sub(center).cross(spin).negate().add(velocity)
    },
  }
}

type Track = ReturnType<typeof track>

// A fresh force event distinguishes a solved pair from a cached
// manifold on sleeping bodies. Never retain WASM views across callbacks.
export function rapierImpacts(
  world: RAPIER.World,
  parts: Part[],
  dt: number,
  substeps: number,
  emit?: ImpactSink,
  loaded?: Set<RAPIER.RigidBody>,
) {
  const tracks = emit ? parts.map(track) : []
  const index = new Map(parts.map((p, i) => [p.physical.handle, i]))
  const queue = new RAPIER.EventQueue(true)
  let step = 0
  return {
    free: () => queue.free(),
    run(subdivision: number, count: number) {
      for (const part of tracks) part.before()
      world.step(queue)
      // Position-driven velocities are computed by Rapier during the step.
      for (const part of tracks) if (part.body.isKinematic()) part.readVelocity()
      const pairs: [number, number][] = []
      queue.drainContactForceEvents((event) => {
        const i = index.get(event.collider1()),
          j = index.get(event.collider2())
        if (loaded) {
          if (i !== undefined) loaded.add(parts[i].body)
          if (j !== undefined) loaded.add(parts[j].body)
        }
        if (!emit || i === undefined || j === undefined) return
        const a = tracks[i].body.isDynamic(),
          b = tracks[j].body.isDynamic()
        if (!a && !b) return
        pairs.push((a && !b) || (a === b && i < j) ? [i, j] : [j, i])
      })
      if (!emit) return
      const clock = solverTime(step, substeps, dt, subdivision / count)
      if (subdivision === count) step++
      const events: ImpactEvent[] = []
      for (const [i, j] of pairs.sort(([a, b], [c, d]) => a - c || b - d)) {
        const a = tracks[i],
          b = tracks[j]
        world.contactPair(a.physical, b.physical, (m, flipped) => {
          const hit = manifold(a, b, m, flipped)
          if (hit) events.push({ ...clock, subdivision, ...hit })
        })
      }
      for (const event of events) emit(event)
    },
  }
}

function manifold(a: Track, b: Track, m: RAPIER.TempContactManifold, flipped: boolean) {
  const normal = new Vector3().copy(m.normal()).multiplyScalar(flipped ? 1 : -1)
  const center = new Vector3()
  let load = 0,
    closing = 0
  const points = m.numContacts()
  for (let i = 0; i < points; i++) {
    const impulse = m.contactImpulse(i)
    if (!(impulse > 0)) continue
    const first = m.localContactPoint1(i)!,
      second = m.localContactPoint2(i)!
    const point = a.point(flipped ? second : first).lerp(b.point(flipped ? first : second), 0.5)
    center.addScaledVector(point, impulse)
    load += impulse
    closing = Math.max(closing, b.speedAt(point).sub(a.speedAt(point)).dot(normal))
  }
  if (!load) return
  return {
    pair: [a.instance.owner, b.instance.owner] as [string, string],
    colliders: [a.instance.name, b.instance.name] as [string, string],
    normal: normal.toArray(),
    pointMm: center.divideScalar(load).toArray(),
    impulseComponents: 'normal' as const,
    impulseKgMmS: normal.multiplyScalar(load).toArray(),
    normalImpulseKgMmS: load,
    closingMmS: closing,
    points,
  }
}
