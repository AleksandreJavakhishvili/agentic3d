import { Quaternion, Vector3 } from 'three'
import { poseLimits } from './joint-certificate.js'
import { jointRotationError } from './joints.js'
import { z } from 'zod'
import { specification } from './certificate.js'
import type { JointSolve, JointStart, JointDrift, placement } from './joint-audit.js'
import { literals } from './lean-values.js'

export const motionLimits = z
  .strictObject({
    maxLinearMmS: z.number().nonnegative(),
    maxAngularRadS: z.number().nonnegative(),
    correction: poseLimits
      .describe(
        'Maximum net change from predicted free drift per dynamic body and solver interval. Requires version 15 drift data.',
      )
      .optional(),
  })
  .describe(
    'Bound center displacement and shortest turn per elapsed second for each active joint body. Requires a stable set of endpoints.',
  )

// Called only after jointSource validates placements and shared body poses.
function poses(sample: JointSolve) {
  const bodies = new Map<
    string,
    {
      center: number[]
      orientation: number[]
      initial: ReturnType<typeof placement>
    }
  >()
  for (const joint of sample.joints) {
    for (const [index, name] of [joint.a, joint.b].entries()) {
      if (bodies.has(name)) continue
      const { center, orientation } = joint.mounts![index]
      bodies.set(name, { center, orientation, initial: joint.setup!.placements[index] })
    }
  }
  return bodies
}

// Integer Newton iteration from a power of two above the root.
function floorRoot(n: bigint) {
  if (n < 2n) return n
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2))
  for (;;) {
    const y = (x + n / x) / 2n
    if (y >= x) return x
    x = y
  }
}

export type CorrectionPeak = { body: string; solve: number; value: number }
export async function motionSource(
  samples: JointSolve[],
  tick: number,
  limits: z.output<typeof motionLimits>,
  startPoses?: JointStart[],
  drift?: JointDrift[][],
) {
  const { maxLinearMmS: linear, maxAngularRadS: angular } = limits
  const lines = [await specification('JointMotion')]
  if (drift) lines.push(await specification('JointDrift'))
  if (limits.correction) {
    if (!drift) throw Error('Correction limits require recorded joint drift')
    lines.push(await specification('JointCorrection'))
  }
  let peakCorrectionMm: CorrectionPeak | undefined
  let peakCorrectionRad: CorrectionPeak | undefined
  const first = tick === 1 || startPoses ? 0 : 1
  if (first >= samples.length) throw Error('Joint motion after tick 1 requires at least two solves')
  let previous = poses(samples[0])
  const names = [...previous.keys()]
  const baseline = new Map(startPoses?.map((p) => [p.name, p]))
  for (let i = first; i < samples.length; i++) {
    const h = samples[i].seconds
    const current = i === 0 ? previous : poses(samples[i])
    const byBody = new Map(samples[i].bodies.map((b, j) => [b.name, drift?.[i][j]]))
    if (current.size !== names.length) throw Error('Joint motion endpoint set changed at solve ' + i)
    names.forEach((name, j) => {
      const finish = current.get(name)
      if (!finish) throw Error('Missing joint motion endpoint ' + name + ' at solve ' + i)
      const prior = i === 0 && startPoses ? baseline.get(name)! : previous.get(name)!
      const { origin, rotation, center } =
        i === 0 && !startPoses
          ? previous.get(name)!.initial
          : { origin: prior.center, rotation: prior.orientation, center: [0, 0, 0] }
      const row = byBody.get(name)
      const correction = row && limits.correction
      const {
        integer,
        literal: n,
        vector: v,
        rotation: q,
        scale: s,
      } = literals([
        h,
        linear,
        angular,
        ...origin,
        ...rotation,
        ...center,
        ...finish.center,
        ...finish.orientation,
        ...(correction && row
          ? [
              correction.maxLinearMm,
              correction.maxAngularRad,
              ...row.velocity,
              ...row.acceleration,
              ...row.spin,
            ]
          : []),
      ])
      if (i === 0 && startPoses)
        lines.push(
          `theorem jointStart0_${j} : Carrier.unitRotation ${s} ${v(rotation.slice(0, 3))} ${n(rotation[3])} = true := by decide +kernel`,
        )
      const start = '⟨' + [v(origin), q(rotation), v(center)].join(',') + '⟩'
      lines.push(
        `theorem jointDisplacement${i}_${j} : Joint.displacement ${s} ${n(h)} ${n(linear)} ${start} ${v(finish.center)} = true := by decide +kernel`,
        `theorem jointTurn${i}_${j} : Joint.turn ${s} ${n(h)} ${n(angular)} ${q(rotation)} ${q(finish.orientation)} = true := by decide +kernel`,
      )
      if (!row) return
      // Approximate peaks help locate a problem even with Lean disabled.
      const { velocity, acceleration, spin } = row
      const initial = new Quaternion().fromArray(rotation)
      const free = new Vector3()
        .fromArray(center)
        .applyQuaternion(initial)
        .add(new Vector3().fromArray(origin))
        .addScaledVector(new Vector3().fromArray(velocity), h)
        .addScaledVector(new Vector3().fromArray(acceleration), 0.5 * h * h)
      const distance = free.distanceTo(new Vector3().fromArray(finish.center))
      const axis = new Vector3().fromArray(spin)
      const angle = axis.length() * h
      if (angle) initial.premultiply(new Quaternion().setFromAxisAngle(axis.normalize(), angle))
      const turn = jointRotationError(
        initial.invert().multiply(new Quaternion().fromArray(finish.orientation)),
        'fixed',
      )
      if (!peakCorrectionMm || distance > peakCorrectionMm.value)
        peakCorrectionMm = { body: name, solve: i, value: distance }
      if (!peakCorrectionRad || turn > peakCorrectionRad.value)
        peakCorrectionRad = { body: name, solve: i, value: turn }
      if (correction) {
        const root = floorRoot(spin.reduce((sum, x) => sum + integer(x) ** 2n, 0n))
        lines.push(
          `theorem jointPositionCorrection${i}_${j} : Joint.positionCorrection ${s} ${n(h)} ${n(correction.maxLinearMm)} ${start} ${v(finish.center)} ${v(velocity)} ${v(acceleration)} = true := by decide +kernel`,
          `theorem jointRotationCorrection${i}_${j} : Joint.rotationCorrection ${s} ${n(h)} ${n(correction.maxAngularRad)} ${root} ${q(rotation)} ${q(finish.orientation)} ${v(spin)} = true := by decide +kernel`,
        )
      }
    })
    if (drift)
      drift[i].forEach(({ velocity, acceleration, spin }, j) => {
        const {
          literal: n,
          vector: v,
          scale: s,
        } = literals([h, linear, angular, ...velocity, ...acceleration, ...spin])
        lines.push(
          `theorem jointSpeed${i}_${j} : Joint.driftSpeed ${s} ${n(h)} ${n(linear)} ${v(velocity)} ${v(acceleration)} = true := by decide +kernel`,
          `theorem jointSpin${i}_${j} : Joint.driftSpin ${n(angular)} ${v(spin)} = true := by decide +kernel`,
        )
      })
    previous = current
  }
  return {
    source: '\n' + lines.join('\n'),
    names,
    peakCorrectionMm,
    peakCorrectionRad,
    checks: (samples.length - first) * names.length,
    first,
  }
}
