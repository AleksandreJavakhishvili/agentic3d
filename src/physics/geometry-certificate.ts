import type { SweepSample } from './rigid-crossing.js'
import { Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { literals, orientationSchema, solidShapes, vectorSchema as vec } from './lean-values.js'
import { sphereContact, type Solid } from './sphere-contact.js'
import type { Assembly } from './assembly-certificate.js'
import type { ContactEnd, ContactSample } from './impact-audit.js'

const pose = z.strictObject({
  shape: z.enum(solidShapes),
  dimensions: vec,
  center: vec,
  orientation: orientationSchema,
})
export const geometrySchema = z.strictObject({
  poses: z.tuple([pose, pose]),
  pointMm: vec,
  overlapMm: z.number(),
  witnessMm: vec,
})
export type ContactGeometry = z.output<typeof geometrySchema>
type Pose = z.output<typeof pose>

// Copy centers before the positional correction. The callback runs only
// for points selected for a geometry certificate.
export function freezeGeometry(a: Solid, b: Solid, overlapMm: number) {
  function freeze(body: Solid): Solid {
    return {
      ...body,
      position: body.position.clone(),
      orientation: body.orientation.clone(),
      inverse: body.inverse.clone(),
    }
  }
  const pair = [freeze(a), freeze(b)] as const
  const snapshot = ({ position, orientation, instance }: Solid): Pose => ({
    center: position.toArray(),
    orientation: orientation.toArray(),
    shape: instance.config.shape,
    dimensions: instance.half.clone().multiplyScalar(2).toArray(),
  })
  return (point: Vector3): ContactGeometry => {
    // Alternating projections merely propose a common point. Lean checks
    // inclusion independently, including when this search fails to converge.
    const witness = point.clone()
    for (let i = 0; i < 64; i++) {
      let moved = false
      for (const part of pair) {
        const gap = sphereContact(witness, 0, part, Infinity)!
        if (gap.overlap < -1e-10) {
          witness.addScaledVector(gap.n, gap.overlap)
          moved = true
        }
      }
      if (!moved) break
    }
    return {
      poses: [snapshot(pair[0]), snapshot(pair[1])],
      pointMm: point.toArray(),
      witnessMm: witness.toArray(),
      overlapMm,
    }
  }
}

type Sample = ContactSample & { geometry?: ContactGeometry; ends?: ContactEnd[]; sweep?: SweepSample }

function poseLiteral(p: Pose, { vector, literal }: ReturnType<typeof literals>) {
  return (
    '⟨' +
    [
      solidShapes.indexOf(p.shape),
      vector(p.dimensions),
      vector(p.center),
      vector(p.orientation.slice(0, 3)),
      literal(p.orientation[3]),
    ].join(',') +
    '⟩'
  )
}

export function geometryStatements(samples: Sample[], assemblies?: Record<string, Assembly>) {
  const specs = new Map<string, string>()
  const manifolds = new Map<string, string>()
  return samples.map((sample, i) => {
    const { poses, pointMm, witnessMm, overlapMm } = sample.geometry!
    const key = JSON.stringify([sample.substep, sample.subdivision, sample.pair])
    const signature = JSON.stringify([poses, sample.normal, overlapMm])
    if (manifolds.has(key) && manifolds.get(key) !== signature)
      throw Error('Inconsistent contact geometry in one manifold')
    manifolds.set(key, signature)
    const arms = poses.map((p, side) => {
      const name = sample.pair[side]
      const spec = JSON.stringify([p.shape, p.dimensions])
      if (specs.has(name) && specs.get(name) !== spec) throw Error('Inconsistent geometry for ' + name)
      specs.set(name, spec)
      const end = sample.ends?.[side]
      if (!end) return
      if (end.inertia) {
        const part = end.owner ? assemblies?.[end.owner]?.parts.find((x) => x.name === name) : undefined
        const dims = part?.dimensionsMm ?? end.inertia.dimensions
        const rotation = new Quaternion(...end.inertia.orientation)
        if (part) rotation.multiply(new Quaternion(...part.orientation))
        if (
          p.shape !== (part?.shape ?? end.inertia.shape) ||
          p.dimensions.some((v, k) => v !== dims[k]) ||
          rotation.toArray().some((v, k) => Math.abs(v - p.orientation[k]) > 1e-12)
        )
          throw Error('Geometry disagrees with inertia for ' + name)
      }
      return end.owner ? end.memberArm : end.arm
    })
    const sweep = sample.sweep
    const enc = literals([
      ...(sweep ? [...sweep.p, ...sweep.v, ...sweep.a, sweep.radius, sweep.fraction] : []),
      ...pointMm,
      ...witnessMm,
      overlapMm,
      ...sample.normal,
      ...poses.flatMap((p) => [...p.center, ...p.dimensions, ...p.orientation]),
      ...arms.flatMap((arm) => arm ?? []),
    ])
    const { vector, scale, literal } = enc
    const names = poses.map((_, side) => 'pose' + i + '_' + side)
    const declarations = poses.map(
      (p, side) => 'def ' + names[side] + ' : ContactGeometry.Pose := ' + poseLiteral(p, enc),
    )
    const point = vector(pointMm),
      normal = vector(sample.normal)
    const args = [scale, ...names, vector(witnessMm), point, normal, literal(overlapMm)]
    const checks = ['ContactGeometry.accepts ' + args.join(' ')]
    if (sweep) {
      const path = [
        scale,
        ...names,
        vector(sweep.p),
        vector(sweep.v),
        vector(sweep.a),
        literal(sweep.radius),
        literal(sweep.fraction),
      ]
      checks.push('ContactGeometry.sweep ' + path.join(' '))
    }
    arms.forEach((arm, side) => {
      if (!arm) return
      const outward = side ? normal : '(Balance.mul (-1) ' + normal + ')'
      const sphere = !sample.ends![side].owner && poses[side].shape === 'sphere'
      checks.push(
        'ContactGeometry.arm ' + [scale, names[side], point, outward, vector(arm), sphere].join(' '),
      )
    })
    return [
      ...declarations,
      `theorem geometry${i} : (${checks.join(' && ')}) = true := by decide +kernel`,
    ].join('\n')
  })
}
