import { Vector3 } from 'three'
import type { Body } from './native.js'
import { reactionImpulse, type RotationAxis } from './rotation-axis.js'
import { angularChange, type constraint } from './impulse.js'
import type { Assembly } from './assembly-certificate.js'

type MountSample = {
  center: number[]
  orientation: number[]
  offset: number[]
  frame: number[]
}
export function placement({ instance }: Body) {
  return {
    origin: instance.position.toArray(),
    rotation: instance.rotation.toArray(),
    center: (instance.assembly?.center ?? instance.center).toArray(),
  }
}
export type Reaction = {
  name: string
  type: 'ball' | 'fixed' | 'slider' | 'hinge'
  a: string
  b: string
  dynamicA: boolean
  dynamicB: boolean
  setup?: {
    anchor: number[]
    axis: number[]
    placements: [ReturnType<typeof placement>, ReturnType<typeof placement>]
  }
  mounts?: [MountSample, MountSample]
  armA: number[]
  armB: number[]
  axis: number[]
  linear: number[]
  couple: number[]
  drive: number
  limit: number
  maxEffort: number
  limited: boolean
  control?: {
    coordinate: number
    inverseMass: number
    target: number
    damping: number
    stiffness: number
    exponential?: {
      load: number
      leading: number
      trailing: number
      impulse: number
      drift: number
    }
    limits?: [number, number]
    supportA?: ReturnType<typeof motion>
    supportB?: ReturnType<typeof motion>
  }
}
export function motion(body: Body) {
  return { velocity: body.velocity.toArray(), spin: body.spin.toArray() }
}
export type JointSolve = {
  seconds: number
  joints: Reaction[]
  bodies: {
    name: string
    mass: number
    shape: Body['instance']['config']['shape']
    dimensions: number[]
    orientation: number[]
    assembly?: Assembly
    before: ReturnType<typeof motion>
    after: ReturnType<typeof motion>
    rotationAxis?: RotationAxis
    reactionKgMm2S?: number[]
    contactLinear: number[]
    contactAngular: number[]
  }[]
}
// Select before allocating evidence. Index counts integration substeps from zero.
export type JointStart = { name: string; center: number[]; orientation: number[] }
export type JointDrift = { velocity: number[]; acceleration: number[]; spin: number[] }
export type JointObserver =
  | JointSink
  | {
      driftAt?(index: number): Map<string, JointDrift> | undefined
      start?: { index: number; record: (poses: JointStart[]) => void }
      atStep(index: number, subdivision: number, end: number, divisions: number): JointSink | undefined
    }
export type JointSink = (solve: JointSolve) => void

export function jointAudit(
  bodies: Set<Body>,
  contacts: ReturnType<typeof constraint>[],
  assembly: (body: Body) => Assembly | undefined,
) {
  const states = Array.from(bodies)
    .filter((b) => b.enabled)
    .map((b) => {
      const { name, config, half } = b.instance
      if (config.type !== 'dynamic') throw Error('Expected a dynamic joint endpoint')
      return {
        b,
        name,
        mass: config.mass,
        shape: config.shape,
        dimensions: half.clone().multiplyScalar(2).toArray(),
        orientation: b.orientation.toArray(),
        assembly: assembly(b),
        before: motion(b),
      }
    })
  const loads = new Map<object, { linear: Vector3; angular: Vector3 }>()
  for (const { b } of states) loads.set(b, { linear: new Vector3(), angular: new Vector3() })
  return (joints: Reaction[]) => {
    for (const contact of contacts)
      for (const row of [contact.normal, contact.u, contact.v]) {
        const first = loads.get(row.a),
          second = loads.get(row.b)
        if (first) row.record(first, true)
        if (second) row.record(second, false)
      }
    return states.map(({ b, ...state }) => {
      const { linear, angular } = loads.get(b)!
      const config = b.instance.config
      const axis = config.type === 'dynamic' && config.rotationAxis
      let support
      if (axis) {
        const remaining = angularChange(b, b.orientation, state.before.spin, b.spin).sub(angular)
        for (const row of joints) {
          const first = row.a === state.name
          if (!first && row.b !== state.name) continue
          const moment = new Vector3(...(first ? row.armA : row.armB))
            .cross(new Vector3(...row.linear))
            .add(new Vector3(...row.couple))
          remaining.addScaledVector(moment, first ? 1 : -1)
        }
        support = { rotationAxis: axis, reactionKgMm2S: reactionImpulse(axis, remaining) }
      }
      return {
        ...state,
        ...support,
        after: motion(b),
        contactLinear: linear.toArray(),
        contactAngular: angular.toArray(),
      }
    })
  }
}
