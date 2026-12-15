import { Vector3 } from 'three'
import type { PhysicsInput, Solver } from '../physics.js'
import { massProperties } from './impulse.js'
import { readLoad } from './forces.js'

// Tail of the resident fiber packet. Only the 19-value balance is
// shared across layers. The node displacements stay in each layer.
export const attachmentSize = 45
type Layer = {
  name: string
  body?: number
  settings: { relativeMass?: number }
  system: { attachment?: { state: Float64Array; solve(mode: 'capture' | 'balance' | 'apply'): void } }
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
      .map((layer, i) => {
        const { state, solve } = layer.system.attachment!
        const load = measurement(name, previous, dt)
        records.set(layer.name, load)
        state[0] = kg * (layer.settings.relativeMass ?? 1)
        state[1] = dynamic ? config.mass : 0
        state[2] = !spinAxis ? -1 : spinAxis.x ? 1 : spinAxis.y ? 2 : spinAxis.z ? 3 : 0
        invInertia.toArray(state, 3)
        gravity.toArray(state, 16)
        state[19] = (i === 0 ? 1 : 0) | (i === list.length - 1 ? 2 : 0)
        return { state, solve, load, balance: state.subarray(20, 39) }
      })
    const push = new Vector3(),
      torque = new Vector3()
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
        for (const member of members) member.solve('capture')
      },
      solve(count: number) {
        if (disabled.has(name)) return
        const { position, orientation } = solver.motion(body)
        let balance: Float64Array | undefined
        for (const member of members) {
          const { state } = member
          position.toArray(state, 6)
          orientation.toArray(state, 9)
          drift.toArray(state, 13)
          if (balance) member.balance.set(balance)
          member.solve('balance')
          balance = member.balance
        }
        push.setScalar(0)
        torque.setScalar(0)
        for (const member of members) {
          const { state, load } = member
          if (member.balance !== balance) member.balance.set(balance!)
          member.solve('apply')
          load.step.force.fromArray(state, 39)
          load.step.moment.fromArray(state, 42)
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
