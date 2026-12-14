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

function vectors() {
  return { force: new Vector3(), moment: new Vector3() }
}

type Peak = { value: number; substep: number; vector: [number, number, number] }
function peak(): Peak {
  return { value: 0, substep: 0, vector: [0, 0, 0] }
}

// The solver keeps impulses in kg mm/s and angular impulses in kg mm²/s.
// Sum vectors before taking magnitudes so opposing loads can cancel.
function measurement(body: string, center: Vector3, dt: number) {
  const step = vectors(),
    attachment = vectors(),
    total = vectors()
  const forceN = peak(),
    torqueNmm = peak()
  const arm = new Vector3()
  function update(result: Peak, impulse: Vector3, index: number) {
    const scale = 0.001 / dt
    const value = impulse.length() * scale
    if (index === 0 || value > result.value) {
      result.value = value
      result.substep = index + 1
      result.vector = impulse.clone().multiplyScalar(scale).toArray()
    }
  }
  return {
    step,
    reset() {
      for (const v of [step, attachment, total]) {
        v.force.setScalar(0)
        v.moment.setScalar(0)
      }
      Object.assign(forceN, peak())
      Object.assign(torqueNmm, peak())
    },
    attached(count: number) {
      attachment.force.addScaledVector(step.force, 1 / (dt * count))
      attachment.moment.addScaledVector(step.moment, 1 / (dt * count))
    },
    impact(point: Vector3, push: Vector3) {
      step.force.add(push)
      step.moment.add(arm.subVectors(point, center).cross(push))
    },
    finish(index: number, count: number) {
      total.force.addScaledVector(step.force, 1 / (dt * count))
      total.moment.addScaledVector(step.moment, 1 / (dt * count))
      update(forceN, step.force, index)
      update(torqueNmm, step.moment, index)
      step.force.setScalar(0)
      step.moment.setScalar(0)
    },
    read() {
      return {
        body,
        ...readLoad(total),
        peakForceN: structuredClone(forceN),
        peakTorqueNmm: structuredClone(torqueNmm),
      }
    },
    attachment: () => readLoad(attachment),
  }
}
type Measurement = ReturnType<typeof measurement>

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
  const records = new Map<string, Measurement>()
  const carriers = Array.from(groups, ([body, list]) => {
    const { name, config, half } = input.instances[body]
    const { invInertia, spinAxis } = massProperties(config, half)
    const dynamic = config.type === 'dynamic'
    const previous = solver.motion(body).position
    const drift = new Vector3()
    const members = list
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((layer) => {
        const { data, velocity } = layer.system
        const load = measurement(name, previous, dt)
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
      for (const { load } of members) load.reset()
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
          angular.sub(cross.crossVectors(center, linear))
          // The combined center eliminates translation. Solve only for the
          // permitted spin before correcting either the carrier or its nodes.
          if (!spinAxis) angular.applyMatrix3(tensor.invert())
          else if (!spinAxis.lengthSq()) angular.setScalar(0)
          else {
            const inertia = spinAxis.dot(cross.copy(spinAxis).applyMatrix3(tensor))
            const speed = spinAxis.dot(angular) / inertia
            angular.copy(spinAxis).multiplyScalar(speed)
          }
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
              load.step.force.add(delta)
              load.step.moment.add(cross.crossVectors(arm, delta))
              correction.add(drift)
              delta
                .fromArray(data, i + 3)
                .sub(correction)
                .toArray(data, i + 3)
              if (velocity) cross.fromArray(data, i).sub(delta).toArray(velocity, k)
              k += 3
            }
          push.add(load.step.force)
          torque.add(load.step.moment)
          load.attached(count)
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
    substep(name: string) {
      return { name, ...readLoad(records.get(name)!.step, dt) }
    },
    impact(layer: string, point: Vector3, push: Vector3) {
      records.get(layer)?.impact(point, push)
    },
    finish(index: number, count: number) {
      for (const load of records.values()) load.finish(index, count)
    },
    read(name: string) {
      return records.get(name)?.read()
    },
    summary(name: string): {
      attachmentLoad?: ReturnType<typeof readLoad>
      carrierLoad?: ReturnType<Measurement['read']>
    } {
      const load = records.get(name)
      return load ? { attachmentLoad: load.attachment(), carrierLoad: load.read() } : {}
    },
  }
}
