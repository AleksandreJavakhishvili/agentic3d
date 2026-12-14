import type { Loads } from './forces.js'
import { expandedParts } from '../game/prefabs.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { id } from '../id.js'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Frame } from '../types.js'
import { impulseRow, massProperties, torque } from './impulse.js'

const mm = z.number().min(-10000).max(10000)
const offset = z.tuple([mm, mm, mm]).default([0, 0, 0])
export const springSchema = z
  .strictObject({
    a: id,
    b: id,
    anchorA: offset,
    anchorB: offset,
    mode: z
      .enum(['axial', 'point'])
      .optional()
      .describe('Point mode pulls anchors together and damps their relative velocity in all three axes'),
    restLength: mm.nonnegative(),
    stiffness: z.number().positive().max(1e9),
    damping: z.number().min(0).max(1e6).default(0),
    tensionOnly: z.boolean().default(false),
    visual: id.optional(),
  })
  .refine(
    (s) => s.mode !== 'point' || (s.restLength === 0 && !s.tensionOnly),
    'Point springs require zero rest length and bilateral force',
  )

export function springSystem(frame: Frame, { springs, instances, dt, gravity }: PhysicsInput) {
  if (!springs || !Object.keys(springs).length) return
  const { parts, targets } = expandedParts(frame.scene)
  const names = new Map(instances.map(({ name }, i) => [name, i]))
  const visuals = new Set<string>()
  const involved = new Set<number>()
  const links = Object.keys(springs)
    .sort()
    .map((name) => {
      const s = springs[name]
      const a = names.get(s.a),
        b = names.get(s.b)
      if (a === undefined || b === undefined) throw Error('Unknown spring body in ' + name)
      if (a === b) throw Error('Spring requires distinct bodies: ' + name)
      if ([a, b].every((i) => instances[i].config.type !== 'dynamic'))
        throw Error('Spring requires a dynamic body: ' + name)
      involved.add(a)
      involved.add(b)
      let width = 0
      if (s.visual) {
        const part = parts[s.visual]
        const visualTarget = targets(s.visual).part + '.'
        if (
          !part ||
          part.shape !== 'cylinder' ||
          part.parent ||
          part.dimensions[0] !== part.dimensions[1] ||
          names.has(s.visual) ||
          visuals.has(s.visual) ||
          Object.values(parts).some((p) => p.parent === s.visual) ||
          frame.scene.animation?.tracks.some((t) => t.target.startsWith(visualTarget))
        )
          throw Error(
            'Spring visual needs its own unparented circular cylinder without children, body or tracks: ' +
              s.visual,
          )
        visuals.add(s.visual)
        width = part.dimensions[0]
      }
      return { name, s, a, b, width, ra: new Vector3(...s.anchorA), rb: new Vector3(...s.anchorB) }
    })
  const properties = instances.map(({ config, half }) => massProperties(config, half))
  const g = new Vector3(...gravity)
  function step(solver: Solver, disabled: Set<string>, seconds: number, external?: Loads) {
    // Work on snapshots so coupled springs see one another's predicted
    // velocities without applying intermediate impulses to either backend.
    const bodies = new Map(
      [...involved].map((i) => {
        const state = solver.motion(i)
        const prop = properties[i]
        const body = { ...state, ...prop, inverse: state.orientation.clone().invert() }
        // Predict mean drift including gravity and the current tick's load.
        if (prop.invMass) {
          state.velocity.addScaledVector(g, dt * 0.5)
          const load = external?.get(i)
          if (load) {
            state.velocity.addScaledVector(load.force, dt * prop.invMass * 0.5)
            state.spin.addScaledVector(torque(body, load.moment), dt * 0.5)
          }
        } else {
          state.velocity.setScalar(0)
          state.spin.setScalar(0)
        }
        return [i, body]
      }),
    )
    const loads: Record<string, number> = {}
    const rows = []
    for (const { name, s, a, b, ra, rb } of links) {
      if (disabled.has(s.a) || disabled.has(s.b)) continue
      loads[name] = 0
      const A = bodies.get(a)!,
        B = bodies.get(b)!
      const u = ra.clone().applyQuaternion(A.orientation),
        v = rb.clone().applyQuaternion(B.orientation)
      const p = A.position.clone().add(u),
        q = B.position.clone().add(v)
      const separation = q.clone().sub(p)
      const length = separation.length()
      const point = s.mode === 'point'
      if (!point && (length < 1e-10 || (s.tensionOnly && length < s.restLength))) continue
      function drivenVelocity(i: number, r: Vector3, anchor: Vector3) {
        const target = instances[i].drive?.(seconds)
        if (!target) return new Vector3()
        return r
          .clone()
          .add(instances[i].center)
          .applyQuaternion(target.rotation)
          .add(target.position)
          .sub(anchor)
          .divideScalar(dt)
      }
      const driver = drivenVelocity(a, ra, p).sub(drivenVelocity(b, rb, q))
      // Point mounts remain well defined even at coincident anchors.
      // Solve the coupled axes on the same predicted bodies as axial links.
      const axes = point
        ? [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]
        : [separation.clone().divideScalar(length)]
      const gain = dt * (s.damping + dt * s.stiffness)
      const components = axes.map((axis) => {
        const row = impulseRow(A, B, u, v, axis)
        const bias = dt * s.stiffness * (point ? separation.dot(axis) : length - s.restLength)
        const speed = driver.dot(axis)
        return { row, axis, bias, speed }
      })
      rows.push({
        solve() {
          let change = 0
          for (const { row, bias, speed } of components) {
            const residual = bias - gain * (row.speed() + speed) - row.total()
            const next = row.total() + residual / (1 + gain / row.mass)
            change = Math.max(change, row.apply(s.tensionOnly ? Math.max(0, next) : next))
          }
          return change
        },
        commit() {
          const delta = new Vector3()
          for (const { axis, row } of components) delta.addScaledVector(axis, row.total())
          if (!delta.lengthSq()) return
          loads[name] = (point ? delta.length() : components[0].row.total()) / dt
          if (A.invMass) solver.impulse(a, delta.toArray(), p)
          if (B.invMass) solver.impulse(b, delta.negate().toArray(), q)
        },
      })
    }
    for (let pass = 0; pass < 12; pass++) {
      let change = 0
      for (const row of rows) change = Math.max(change, row.solve())
      if (change < 1e-10) break
    }
    for (const row of rows) row.commit()
    return loads
  }
  function place(get: (name: string) => number[], set: (name: string, matrix: number[]) => void) {
    const anchor = (i: number, r: Vector3) => {
      const { name, center, scale } = instances[i]
      return r
        .clone()
        .add(center)
        .divide(scale)
        .applyMatrix4(new Matrix4().fromArray(get(name)))
    }
    for (const { s, a, b, width, ra, rb } of links) {
      if (!s.visual) continue
      const p = anchor(a, ra),
        q = anchor(b, rb)
      const axis = q.clone().sub(p)
      const scale = new Vector3(width, width, Math.max(0.001, axis.length()))
      const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), axis.normalize())
      set(s.visual, new Matrix4().compose(p.lerp(q, 0.5), rotation, scale).toArray())
    }
  }
  function potential(motions: ReturnType<Solver['motion']>[], disabled: ReadonlySet<string>) {
    let energy = 0
    for (const { s, a, b, ra, rb } of links) {
      if (disabled.has(s.a) || disabled.has(s.b)) continue
      const p = ra.clone().applyQuaternion(motions[a].orientation).add(motions[a].position)
      const q = rb.clone().applyQuaternion(motions[b].orientation).add(motions[b].position)
      const stretch = p.distanceTo(q) - s.restLength
      if (!s.tensionOnly || stretch > 0) energy += 0.5 * s.stiffness * stretch * stretch
    }
    return energy
  }
  return { step, place, potential }
}
