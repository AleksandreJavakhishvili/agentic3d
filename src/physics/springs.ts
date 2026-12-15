import { fixedBatch, motionLayout } from './rigid-runtime.js'
import { packInertia } from './motion.js'
import type { Loads } from './forces.js'
import { expandedParts } from '../game/prefabs.js'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { id } from '../id.js'
import type { PhysicsInput, Solver } from '../physics.js'
import type { Frame } from '../types.js'
import { carrierMotion, bodyProperties } from './impulse.js'

export const minimumSpringLength = 1e-10
type SpringSolve = {
  mode: 'axial' | 'point'
  damping: number
  axes: { separationMm: number; closingMmS: number; impulseKgMmS: number }[]
}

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
    integrator: z
      .enum(['implicit', 'symplectic'])
      .optional()
      .describe(
        'Implicit for stiff systems (default). Symplectic Euler for resolved oscillations, with implicit damping.',
      ),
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
  // Keep static mass properties and link definitions in the world's buffer.
  const stride = motionLayout.properties + 31
  const bodyIndices = [...involved]
  const ids = new Map(bodyIndices.map((i, slot) => [i, slot]))
  const linkStart = 11 + stride * bodyIndices.length
  const batch = fixedBatch('spring_v1', linkStart + 37 * links.length)
  batch.packet.set([bodyIndices.length, links.length, dt, ...gravity, minimumSpringLength])
  const bodies = bodyIndices.map((i, slot) => {
    const at = 11 + stride * slot
    const instance = instances[i]
    const prop = bodyProperties(instance)
    packInertia(prop, batch.packet, at)
    batch.packet[at + 22] = prop.invMass
    batch.packet[at + 42] = Number(!!instance.drive)
    const center = instance.assembly?.center ?? instance.center
    center.toArray(batch.packet, at + 43)
    return { i, at, instance }
  })
  for (const [slot, { s, a, b }] of links.entries()) {
    const mode = Number(s.mode === 'point') + 2 * Number(s.integrator === 'symplectic')
    batch.packet.set(
      [
        ids.get(a)!,
        ids.get(b)!,
        ...s.anchorA,
        ...s.anchorB,
        s.restLength,
        s.stiffness,
        s.damping,
        mode,
        Number(s.tensionOnly),
      ],
      linkStart + slot * 37,
    )
  }
  function solve(disabled: ReadonlySet<string>, energy: boolean) {
    const p = batch.packet
    p[10] = Number(energy)
    for (const [slot, { s }] of links.entries())
      p[linkStart + slot * 37 + 13] = Number(!disabled.has(s.a) && !disabled.has(s.b))
    if (batch.run() !== 0) throw Error('Invalid spring geometry or nonfinite spring response')
    return batch.packet
  }
  type State = ReturnType<typeof carrierMotion>
  let transfers:
    | {
        name: string
        centerMm: [number, number, number]
        before: State
        after: State
        predicted: State
      }[]
    | undefined
  let observations: Record<string, SpringSolve> | undefined
  const stats = {
    sparseGroups: 0,
    matrixFreeGroups: 0,
    unresolvedGroups: 0,
    axes: 0,
    worst: null as null | {
      tick: number
      substep: number
      name: string
      axis: number
      errorKgMmS: number
    },
  }

  function step(
    solver: Solver,
    disabled: Set<string>,
    seconds: number,
    external?: Loads,
    audit?: { tick: number; substep: number },
  ) {
    const samples: Record<string, SpringSolve> | undefined = audit ? {} : undefined
    observations = samples
    const starts = audit ? new Map<number, State>() : undefined
    const p = batch.packet
    for (const { i, at, instance } of bodies) {
      const state = solver.motion(i)
      if (starts && p[at + 22] && !disabled.has(instance.name)) starts.set(i, carrierMotion(state))
      state.orientation.toArray(p, at + 23)
      state.position.toArray(p, at + 27)
      state.velocity.toArray(p, at + 30)
      state.spin.toArray(p, at + 33)
      const load = external?.get(i)
      if (load) {
        load.force.toArray(p, at + 36)
        load.moment.toArray(p, at + 39)
      } else p.fill(0, at + 36, at + 42)
      const target = instance.drive?.(seconds)
      if (target) {
        target.rotation.toArray(p, at + 46)
        target.position.toArray(p, at + 50)
      }
    }
    const out = solve(disabled, false)
    stats.sparseGroups += out[7]
    stats.matrixFreeGroups += out[8]
    stats.unresolvedGroups += out[9]
    const loads: Record<string, number> = {}
    for (const [slot, { name, s, a, b }] of links.entries()) {
      const at = linkStart + slot * 37 + 14
      if (!out[at - 1]) continue
      loads[name] = out[at + 9]
      if (audit && samples) {
        const axes: SpringSolve['axes'] = []
        const count = out[at + 10]
        for (let axis = 0; axis < Math.max(1, count); axis++) {
          const start = at + 11 + axis * 4
          axes.push({
            separationMm: out[start],
            closingMmS: out[start + 1],
            impulseKgMmS: out[start + 2],
          })
          if (!count) continue
          const errorKgMmS = out[start + 3]
          stats.axes++
          if (!stats.worst || errorKgMmS > stats.worst.errorKgMmS)
            stats.worst = { ...audit, name, axis, errorKgMmS }
        }
        samples[name] = { mode: s.mode ?? 'axial', damping: s.damping, axes }
      }
      const x = out[at + 6],
        y = out[at + 7],
        z = out[at + 8]
      if (!x && !y && !z) continue
      if (instances[a].config.type === 'dynamic')
        solver.impulse(a, [x, y, z], new Vector3().fromArray(out, at))
      if (instances[b].config.type === 'dynamic')
        solver.impulse(b, [-x, -y, -z], new Vector3().fromArray(out, at + 3))
    }
    transfers =
      starts &&
      Array.from(starts, ([i, before]) => {
        const at = 11 + stride * ids.get(i)!
        const after = solver.motion(i)
        const position = new Vector3().fromArray(out, at + 27)
        if (!after.position.equals(position))
          throw Error('Spring impulse changed body position before integration: ' + instances[i].name)
        return {
          name: instances[i].name,
          centerMm: position.toArray(),
          before,
          after: carrierMotion(after),
          predicted: {
            velocityMmS: new Vector3().fromArray(out, at + 30).toArray(),
            spinRadS: new Vector3().fromArray(out, at + 33).toArray(),
            orientation: before.orientation,
          },
        }
      })
    return loads
  }
  function place(get: (name: string) => number[], set: (name: string, matrix: number[]) => void) {
    const anchor = (i: number, r: Vector3) => {
      const { name, center, scale } = instances[i]
      return r
        .clone()
        .add(instances[i].assembly?.center ?? center)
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
    for (const { i, at } of bodies) {
      motions[i].orientation.toArray(batch.packet, at + 23)
      motions[i].position.toArray(batch.packet, at + 27)
    }
    return solve(disabled, true)[7]
  }
  return {
    step,
    place,
    potential,
    transfers: () => transfers && structuredClone(transfers),
    profile: () => observations && structuredClone(stats),
    read: () => observations && structuredClone(observations),
  }
}
