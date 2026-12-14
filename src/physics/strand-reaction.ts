import { Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import { massProperties, torque } from './impulse.js'

export type Root = { body: number; point: Vector3; weight: number; dynamic: boolean; layer?: string }

// A swept contact can load two pins on the same rigid body. Combine
// their signed Jacobians before computing the effective inverse mass.
export function strandReaction(
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
  nodeMassKg: number,
  impact?: (layer: string, point: Vector3, push: Vector3) => void,
) {
  const properties = input.instances.map(({ config, half }) => massProperties(config, half))
  return {
    root(
      body: number | undefined,
      data: Float64Array,
      offset: number,
      weight: number,
      layer?: string,
    ): Root | undefined {
      if (!weight || body === undefined || disabled.has(input.instances[body].name)) return
      return {
        body,
        point: new Vector3().fromArray(data, offset),
        weight,
        dynamic: !!properties[body].invMass,
        layer,
      }
    },
    response(
      normal: Vector3,
      left: Root | undefined,
      right: Root | undefined,
      scale: number,
      change?: Vector3,
    ) {
      const roots = [left, right].filter((r): r is Root => !!r)
      const kg = nodeMassKg * scale
      let speed = 0,
        inverseMass = 0
      for (const i of new Set(roots.filter((r) => r.dynamic).map((r) => r.body))) {
        const motion = solver.motion(i)
        const body = { ...motion, ...properties[i], inverse: motion.orientation.clone().invert() }
        let weight = 0
        const moment = new Vector3()
        for (const root of roots)
          if (root.body === i) {
            weight += root.weight
            moment.addScaledVector(root.point.clone().sub(body.position).cross(normal), root.weight)
          }
        speed += weight * normal.dot(body.velocity) + moment.dot(body.spin)
        const spin = torque(body, moment)
        inverseMass += weight * weight * body.invMass + moment.dot(spin)
        // Off-axis entries of the contact response include rotation.
        if (change) {
          change.addScaledVector(normal, kg * weight * weight * body.invMass)
          for (const root of roots)
            if (root.body === i)
              change.addScaledVector(
                spin.clone().cross(root.point.clone().sub(body.position)),
                kg * root.weight,
              )
        }
      }
      // The strand arrays store displacement per substep. The rigid
      // backend accepts world impulses in kg mm/s at world points in mm.
      return {
        speed: speed * input.dt,
        inverseMass: inverseMass * kg,
        apply(impulse: number, direction = normal) {
          for (const root of roots) {
            const push = direction.clone().multiplyScalar((root.weight * impulse * kg) / input.dt)
            if (root.layer) impact?.(root.layer, root.point, push)
            if (root.dynamic) solver.impulse(root.body, push.toArray(), root.point)
          }
          return (impulse * kg) / input.dt
        },
      }
    },
  }
}
