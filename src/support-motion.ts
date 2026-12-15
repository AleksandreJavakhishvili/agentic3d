import { Quaternion } from 'three'
import { z } from 'zod'
import { orientationSchema, vectorSchema as vec, type literals } from './physics/lean-values.js'
import { intervalSpins, physicalInertia } from './support-forces.js'
import { id } from './id.js'

const frame = z.strictObject({
  sample: z.number().nonnegative(),
  points: z.array(vec).min(1).max(64),
  orientations: z.array(orientationSchema.nullable()).min(1).max(64),
})
export const supportMotionSchema = z.strictObject({
  gravityMmS2: vec,
  planeZ: z.number(),
  dt: z.number().positive().optional(),
  loads: z
    .array(
      z.strictObject({
        object: id,
        kg: z.number().positive(),
        inertiaKgMm2: z.array(z.number()).length(9).refine(physicalInertia).optional(),
      }),
    )
    .min(1)
    .max(64),
  frames: z.array(frame).min(3).max(66),
})
export type SupportMotion = z.output<typeof supportMotionSchema>
export type SupportFrame = z.output<typeof frame>

export function motionTimes(axis: string, samples: number[], dt?: number) {
  if (axis === 'tick' && !dt) throw Error('Replay requires physics timestep')
  const times = samples.map((sample) => {
    if (!dt) return sample
    if (axis === 'tick') {
      if (!Number.isSafeInteger(sample)) throw Error('Invalid support tick')
      return sample * dt
    }
    const tick = Math.round(sample / dt)
    if (Math.abs(sample / dt - tick) > 1e-8)
      throw Error('Inertial physics samples must align with the physics timestep')
    return tick * dt
  })
  if (times.some((t, i) => !Number.isFinite(t) || (i > 0 && t <= times[i - 1])))
    throw Error('Invalid support times')
  return times
}

// Require a single shared pose per sample, including both boundary poses.
// Adjacent proofs cannot substitute different values at the same instant.
export function motionWindows(
  motion: SupportMotion,
  axis: string,
  samples: number[],
  unchecked: number[],
) {
  const { frames, loads, dt } = motion
  if (new Set(loads.map((l) => l.object)).size !== loads.length) throw Error('Duplicate support load')
  const seconds = motionTimes(
    axis,
    frames.map((f) => f.sample),
    dt,
  )
  for (const { points, orientations } of frames) {
    if (
      points.length !== loads.length ||
      orientations.length !== loads.length ||
      loads.some((l, i) => Boolean(l.inertiaKgMm2) !== Boolean(orientations[i]))
    )
      throw Error('Support motion load mismatch')
    if (orientations.some((q) => q && Math.abs(Math.hypot(...q) - 1) > 1e-12))
      throw Error('Invalid support orientation')
  }
  let checked = 0,
    skipped = 0
  const windows = []
  for (let i = 1; i < frames.length - 1; i++) {
    if (frames[i].sample === samples[checked]) {
      windows.push(windowAt(motion, i, seconds))
      checked++
    } else if (frames[i].sample === unchecked[skipped]) skipped++
    else throw Error('Missing support sample')
  }
  if (checked !== samples.length || skipped !== unchecked.length)
    throw Error('Unexpected support samples')
  return windows
}

function windowAt(motion: SupportMotion, i: number, seconds: number[]) {
  const { planeZ, gravityMmS2, frames, loads } = motion
  const times = seconds.slice(i - 1, i + 2)
  const values = [...times, planeZ, ...gravityMmS2]
  const poses = frames.slice(i - 1, i + 2)
  const entries = loads.map(({ kg, inertiaKgMm2 }, j) => {
    const points = poses.map((f) => f.points[j])
    values.push(kg, ...points.flat())
    if (!inertiaKgMm2) return { kg, points }
    const [a, b, c] = poses.map((f) => new Quaternion().fromArray(f.orientations[j]!))
    const { incoming, outgoing } = intervalSpins(a, b, c, times[1] - times[0], times[2] - times[1])
    const columns = [0, 3, 6].map((k) => inertiaKgMm2.slice(k, k + 3))
    const rotor = {
      columns,
      poses: [b, a, c],
      incoming: incoming.toArray(),
      outgoing: outgoing.toArray(),
    }
    values.push(
      ...inertiaKgMm2,
      ...rotor.poses.flatMap((q) => q.toArray()),
      ...rotor.incoming,
      ...rotor.outgoing,
    )
    return { kg, points, rotor }
  })
  return {
    values,
    encode({ literal: n, vector: v }: ReturnType<typeof literals>, spin: number[]) {
      const pose = (q: Quaternion) => '⟨' + v([q.x, q.y, q.z]) + ',' + n(q.w) + '⟩'
      const defs = entries.map(({ kg, points, rotor: r }) => {
        const rotation = r
          ? '(some ⟨' +
            [...r.poses.map(pose), ...r.columns.map(v), v(r.incoming), v(r.outgoing)].join(',') +
            '⟩)'
          : 'none'
        return '⟨' + [n(kg), ...points.map(v), rotation].join(',') + '⟩'
      })
      return [...times.map(n), n(planeZ), v(gravityMmS2), v(spin), '[' + defs.join(',') + ']'].join(' ')
    },
  }
}
