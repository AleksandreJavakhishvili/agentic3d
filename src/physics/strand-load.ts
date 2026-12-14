import { Matrix3, Matrix4, Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import { layout } from './strand-contact.js'
import { massProperties } from './impulse.js'
import { readLoad } from './forces.js'

const { stride, joint, tip } = layout
type Layer = {
  name: string
  body?: number
  settings: { relativeMass?: number }
  system: { data: Float64Array; velocity?: Float64Array }
}

// Parallel-axis contribution m (|r|² I - r rᵀ), in world coordinates.
function addPoint(tensor: Matrix3, { x, y, z }: Vector3, mass: number) {
  const e = tensor.elements
  e[0] += mass * (y * y + z * z)
  e[4] += mass * (x * x + z * z)
  e[8] += mass * (x * x + y * y)
  e[1] -= mass * x * y
  e[2] -= mass * x * z
  e[5] -= mass * y * z
  e[3] = e[1]
  e[6] = e[2]
  e[7] = e[5]
}

// Treat the strand predictor as a proposed change of relative velocities.
// Recoil is the minimum kinetic correction shared by the carrier and all
// its nodes. Solve about the combined center to decouple spin and drift.
export function strandLoads(
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
  layers: Layer[],
  kg: number,
) {
  const dt = input.dt
  const gravity = new Vector3(...input.gravity).multiplyScalar(dt * dt)
  const groups = new Map<number, Layer[]>()
  for (const layer of layers)
    if (layer.body !== undefined) {
      const list = groups.get(layer.body) ?? []
      list.push(layer)
      groups.set(layer.body, list)
    }
  const records = new Map<string, { force: Vector3; moment: Vector3 }>()
  const carriers = Array.from(groups, ([body, list]) => {
    const { name, config, half } = input.instances[body]
    const { invInertia } = massProperties(config, half)
    const dynamic = config.type === 'dynamic'
    const previous = solver.motion(body).position
    const drift = new Vector3()
    const members = list
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((layer) => {
        const { data, velocity } = layer.system
        const load = { force: new Vector3(), moment: new Vector3() }
        records.set(layer.name, load)
        return {
          data,
          velocity,
          load,
          free: new Float64Array((6 * data.length) / stride),
          mass: kg * (layer.settings.relativeMass ?? 1),
        }
      })
    const arm = new Vector3(),
      delta = new Vector3(),
      cross = new Vector3()
    function clear() {
      for (const { load } of members) {
        load.force.setScalar(0)
        load.moment.setScalar(0)
      }
    }
    return {
      body,
      drift,
      reset() {
        previous.copy(solver.motion(body).position)
        clear()
      },
      capture(index: number) {
        if (!index) clear()
        const { position, velocity } = solver.motion(body)
        // A ballistic drift uses average velocity. The velocity stored in
        // Verlet history must correspond to the end of this substep.
        drift.copy(velocity).multiplyScalar(dt).sub(position).add(previous)
        previous.copy(position)
        if (disabled.has(name)) {
          drift.setScalar(0)
          return
        }
        for (const { data, free } of members) {
          for (let j = 0, k = 0; j < data.length; j += stride)
            for (let i = j + joint; i <= j + tip; i += 6) {
              delta
                .fromArray(data, i)
                .sub(arm.fromArray(data, i + 3))
                .add(gravity)
                .toArray(free, k)
              k += 3
            }
        }
      },
      solve(count: number) {
        if (disabled.has(name)) return
        const { position, orientation } = solver.motion(body)
        const center = new Vector3(),
          linear = new Vector3(),
          angular = new Vector3()
        let total = dynamic ? config.mass : 0
        const rotation = new Matrix3().setFromMatrix4(
          new Matrix4().makeRotationFromQuaternion(orientation),
        )
        const tensor = new Matrix3()
        if (dynamic) {
          tensor.set(1 / invInertia.x, 0, 0, 0, 1 / invInertia.y, 0, 0, 0, 1 / invInertia.z)
          tensor.premultiply(rotation).multiply(rotation.transpose())
        }
        for (const { data, free, mass } of members) {
          total += (mass * free.length) / 3
          for (let j = 0, k = 0; j < data.length; j += stride)
            for (let i = j + joint; i <= j + tip; i += 6) {
              arm.fromArray(data, i).sub(position)
              delta
                .fromArray(data, i)
                .sub(cross.fromArray(data, i + 3))
                .add(drift)
                .sub(cross.fromArray(free, k))
              delta.toArray(free, k)
              k += 3
              if (!dynamic) continue
              center.addScaledVector(arm, mass)
              addPoint(tensor, arm, mass)
              linear.addScaledVector(delta, -mass)
              angular.addScaledVector(cross.crossVectors(arm, delta), -mass)
            }
        }
        if (dynamic) {
          center.divideScalar(total)
          addPoint(tensor, center, -total)
          angular.sub(cross.crossVectors(center, linear)).applyMatrix3(tensor.invert())
          linear.divideScalar(total).sub(cross.crossVectors(angular, center))
        }
        const push = new Vector3(),
          torque = new Vector3()
        const correction = new Vector3()
        for (const { data, free, mass, velocity, load } of members) {
          for (let j = 0, k = 0; j < data.length; j += stride)
            for (let i = j + joint; i <= j + tip; i += 6) {
              arm.fromArray(data, i).sub(position)
              correction.crossVectors(angular, arm).add(linear)
              delta
                .fromArray(free, k)
                .add(correction)
                .multiplyScalar(-mass / dt)
              push.add(delta)
              torque.add(cross.crossVectors(arm, delta))
              load.force.addScaledVector(delta, 1 / (dt * count))
              load.moment.addScaledVector(cross, 1 / (dt * count))
              correction.add(drift)
              delta
                .fromArray(data, i + 3)
                .sub(correction)
                .toArray(data, i + 3)
              if (velocity) cross.fromArray(data, i).sub(delta).toArray(velocity, k)
              k += 3
            }
        }
        if (dynamic && (push.lengthSq() || torque.lengthSq()))
          solver.impulse(body, push.toArray(), undefined, torque)
      },
    }
  })
  const byBody = new Map(carriers.map((c) => [c.body, c]))
  return {
    reset(i: number) {
      byBody.get(i)?.reset()
    },
    drift(body?: number) {
      return body === undefined ? undefined : byBody.get(body)?.drift
    },
    capture(index: number) {
      for (const c of carriers) c.capture(index)
    },
    solve(count: number) {
      for (const c of carriers) c.solve(count)
    },
    summary(name: string): { attachmentLoad?: ReturnType<typeof readLoad> } {
      const load = records.get(name)
      return load ? { attachmentLoad: readLoad(load) } : {}
    },
  }
}
