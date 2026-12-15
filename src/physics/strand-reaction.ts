import { Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import { fixedBatch, motionLayout } from './rigid-runtime.js'
import { packInertia } from './motion.js'
import { massProperties } from './impulse.js'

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
  const stride = 6 + motionLayout.properties + 13
  const output = 13 + 2 * stride
  const { packet: p, run } = fixedBatch('point_response_v1', output + 9)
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
      basis?: { tangent: Vector3; bitangent: Vector3 },
    ) {
      const roots = [left, right].filter((r): r is Root => !!r)
      const kg = nodeMassKg * scale
      p[0] = input.dt
      p[1] = kg
      p[2] = 0
      p[3] = basis ? 3 : 1
      normal.toArray(p, 4)
      basis?.tangent.toArray(p, 7)
      basis?.bitangent.toArray(p, 10)
      for (const root of roots) {
        if (!root.dynamic) continue
        const offset = 13 + stride * p[2]++
        const props = properties[root.body]
        p[offset] = root.body
        p[offset + 1] = root.weight
        root.point.toArray(p, offset + 2)
        p[offset + 5] = props.invMass
        packInertia(props, p, offset + 6)
        const motion = solver.motion(root.body)
        const state = offset + 6 + motionLayout.properties
        motion.position.toArray(p, state)
        motion.velocity.toArray(p, state + 3)
        motion.spin.toArray(p, state + 6)
        motion.orientation.toArray(p, state + 9)
      }
      if (run() !== 0) throw Error('Invalid point response')
      // Detach each response before another observation reuses the scratch.
      const tangents = basis
        ? {
            u: p[output + 1],
            v: p[output + 2],
            uu: p[output + 4],
            vv: p[output + 5],
            nu: p[output + 6],
            nv: p[output + 7],
            uv: p[output + 8],
          }
        : undefined
      // The strand arrays store displacement per substep. The rigid
      // backend accepts world impulses in kg mm/s at world points in mm.
      return {
        speed: p[output],
        inverseMass: p[output + 3],
        tangents,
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
