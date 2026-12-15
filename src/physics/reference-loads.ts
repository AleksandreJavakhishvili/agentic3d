import { Quaternion, Vector3 } from 'three'
import type { Scene } from '../types.js'
import type { ApplicationPoint, LoadCommand } from './push.js'

type Physics = NonNullable<Scene['physics']>
type Schedule = Pick<Physics, 'forces' | 'impulses'>
type Impulse = NonNullable<Physics['impulses']>[number]
type Force = NonNullable<Physics['forces']>[number]

// A projected load is constant on rails. About a pivot, a world vector paired
// with a rotating vector adds one sine and cosine of the reference angle.
export type Projection = { constant: number; cosine?: number; sine?: number }
export function referenceLoads(
  schedule: Schedule,
  targets: ReadonlySet<string>,
  gravity: Projection,
  projectForce: (force: Force) => Projection,
  projectImpulse: (impulse: Impulse) => Projection,
) {
  type Interval = { value: Projection; end: number }
  const starts = new Map<number, Interval[]>()
  const active = new Set<Interval>()
  const kicks = new Map<number, Projection[]>()
  function force(f: Force) {
    if (!targets.has(f.target)) return
    const list = starts.get(f.start) ?? []
    list.push({ value: projectForce(f), end: f.end })
    starts.set(f.start, list)
  }
  function impulse(i: Impulse) {
    if (!targets.has(i.target)) return
    const list = kicks.get(i.step) ?? []
    list.push(projectImpulse(i))
    kicks.set(i.step, list)
  }
  schedule.forces?.forEach(force)
  schedule.impulses?.forEach(impulse)
  return {
    input(start: number, command: LoadCommand) {
      if (command.type === 'force') force({ ...command, start, end: start + command.ticks - 1 })
      else impulse({ ...command, step: start })
    },
    at(tick: number, angle = 0) {
      for (const item of starts.get(tick) ?? []) active.add(item)
      starts.delete(tick)
      let acceleration = gravity.constant,
        cosine = gravity.cosine ?? 0,
        sine = gravity.sine ?? 0
      for (const item of active) {
        acceleration += item.value.constant
        cosine += item.value.cosine ?? 0
        sine += item.value.sine ?? 0
        if (item.end === tick) active.delete(item)
      }
      let kick = 0
      for (const p of kicks.get(tick) ?? [])
        kick += p.constant + (p.cosine ?? 0) * Math.cos(angle) + (p.sine ?? 0) * Math.sin(angle)
      kicks.delete(tick)
      return { acceleration, cosine, sine, kick }
    },
  }
}

export type HingeMember = { mass: number; rotation: Quaternion; centerToPivot: Vector3 }
export function hingeLoads(
  schedule: Schedule & Pick<Physics, 'gravity'>,
  members: ReadonlyMap<string, HingeMember>,
  inertia: number,
  axis: Vector3,
  pivot: Vector3,
) {
  function project(
    { rotation, centerToPivot }: HingeMember,
    vector: Vector3,
    local: boolean,
    at?: ApplicationPoint,
  ): Projection {
    const movingArm = !at || 'local' in at
    const arm = movingArm
      ? new Vector3(...(at?.local ?? [0, 0, 0])).sub(centerToPivot).applyQuaternion(rotation)
      : new Vector3(...at.world).sub(pivot)
    if (local) vector.applyQuaternion(rotation)
    const torque = axis.dot(new Vector3().crossVectors(arm, vector)) / inertia
    if (movingArm === local) return { constant: torque }
    // Rotate just the local vector by a quarter turn in the plane normal to the shaft.
    const perpendicular = new Vector3().crossVectors(axis, local ? vector : arm)
    const sine = axis.dot(local ? arm.cross(perpendicular) : perpendicular.cross(vector)) / inertia
    return { constant: 0, cosine: torque, sine }
  }
  const gravity = { constant: 0, cosine: 0, sine: 0 }
  for (const member of members.values()) {
    const contribution = project(
      member,
      new Vector3(...schedule.gravity).multiplyScalar(member.mass),
      false,
    )
    gravity.cosine += contribution.cosine ?? 0
    gravity.sine += contribution.sine ?? 0
  }
  return referenceLoads(
    schedule,
    new Set(members.keys()),
    gravity,
    (f) =>
      project(
        members.get(f.target)!,
        new Vector3(...f.newtons).multiplyScalar(1000),
        f.space === 'local',
        f.at,
      ),
    (i) => project(members.get(i.target)!, new Vector3(...i.vector), false, i.at),
  )
}
