import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { checkContactSource, specification, packetReference } from './physics/certificate.js'
import { literals } from './physics/lean-values.js'
import { exportDirectory } from './workspace.js'

const xy = z.tuple([z.number(), z.number()])
const radiusMm = z.number().positive()
const infeasible = z.literal('infeasible')
const evidence = z.union([
  z.strictObject({
    status: z.literal('feasible'),
    radiusMm,
    contacts: z
      .array(z.strictObject({ pointXY: xy, forceN: z.array(z.number()).length(3) }))
      .min(1)
      .max(6),
  }),
  z.strictObject({
    status: infeasible,
    radiusMm,
    separator: z.array(z.number()).length(5),
    gap: z.number().positive(),
    edgeXY: z.array(xy).length(2).optional(),
  }),
  z.strictObject({ status: infeasible }),
])
const sampleSchema = z.strictObject({
  sample: z.number().nonnegative(),
  polygonXY: z.array(xy).min(3).max(256),
  loadXY: xy,
  normalN: z.number().positive(),
  shearXYN: xy,
  yawMomentNmm: z.number(),
  staticFriction: z.number().nonnegative(),
  evidence,
})
export type SupportObservation = z.input<typeof sampleSchema>
const schema = z.strictObject({
  version: z.literal(1),
  axis: z.enum(['seconds', 'tick']),
  unchecked: z.array(z.number().nonnegative()).max(64),
  samples: z.array(sampleSchema).min(1).max(64),
})
export const frictionCheck = z.union([
  z.boolean(),
  z.strictObject({
    sha256: packetReference.sha256,
    leanSha256: packetReference.sha256
      .describe('Expected SHA-256 of the generated Lean source.')
      .optional(),
  }),
])

// Emit only validated numeric literals and fixed tags. The reported solver
// residual plays no role in the decision. Lean sums the contacts again.
function statement(sample: SupportObservation, index: number) {
  const { polygonXY, loadXY, normalN, shearXYN, yawMomentNmm, staticFriction, evidence: f } = sample
  const values = [...polygonXY.flat(), ...loadXY, normalN, ...shearXYN, yawMomentNmm, staticFriction]
  if (f.status === 'feasible') {
    values.push(f.radiusMm)
    for (const c of f.contacts) values.push(...c.pointXY, ...c.forceN)
  } else if ('separator' in f) values.push(f.radiusMm, ...f.separator, f.gap, ...(f.edgeXY ?? []).flat())
  const { scale, literal: n, vector: v } = literals(values)
  const points = (ps: number[][]) => '[' + ps.map(v).join(',') + ']'
  const demand =
    '⟨' +
    [
      scale,
      points(polygonXY),
      v(loadXY),
      n(normalN),
      v(shearXYN),
      n(yawMomentNmm),
      n(staticFriction),
    ].join(',') +
    '⟩'
  let predicate: string
  if (f.status === 'feasible') {
    const cs = f.contacts.map(
      ({ pointXY, forceN }) => '⟨' + [v(pointXY), v(forceN.slice(0, 2)), n(forceN[2])].join(',') + '⟩',
    )
    predicate = 'feasible ' + demand + ' ' + n(f.radiusMm) + ' [' + cs.join(',') + ']'
  } else if ('separator' in f) {
    predicate = [
      'excluded',
      demand,
      n(f.radiusMm),
      n(f.gap),
      v(f.separator),
      points(f.edgeXY ?? []),
    ].join(' ')
  } else predicate = 'excessive ' + demand
  return (
    'theorem supportFriction' +
    index +
    ' : SupportEvidence.' +
    predicate +
    ' = true := by decide +kernel'
  )
}

export async function supportFrictionSource(packet: unknown) {
  const { samples } = schema.parse(packet)
  if (samples.reduce((n, s) => n + s.polygonXY.length, 0) > 2048)
    throw Error('Support proof exceeds 2048 vertices')
  return [
    await specification('SupportEvidence'),
    'set_option maxRecDepth 4096',
    ...samples.map(statement),
  ].join('\n')
}

export async function verifySupportFriction(packet: unknown) {
  return checkContactSource(await supportFrictionSource(packet))
}

export async function exportSupportProof(
  samples: SupportObservation[],
  axis: string,
  unchecked: number[],
  check: z.output<typeof frictionCheck>,
) {
  if (!samples.length) {
    if (typeof check === 'object') throw Error('No support evidence for pinned replay')
    return { status: 'noEvidence' as const, unchecked, samples: [] }
  }
  const packet = { version: 1, axis, unchecked, samples }
  const data = JSON.stringify(packet)
  const digest = sha256(data)
  if (typeof check === 'object' && check.sha256 !== digest)
    throw Error('Support observations SHA-256 mismatch')
  const source = await supportFrictionSource(packet)
  const leanSha256 = sha256(source)
  if (typeof check === 'object' && check.leanSha256 && check.leanSha256 !== leanSha256)
    throw Error('Support Lean SHA-256 mismatch')
  const dir = await exportDirectory()
  const observations = join(dir, 'support.json'),
    proof = join(dir, 'Support.lean')
  await Promise.all([writeFile(observations, data), writeFile(proof, source)])
  const result = await checkContactSource(source)
  return {
    ...result,
    observations,
    proof,
    sha256: digest,
    leanSha256,
    unchecked,
    samples: samples.map((s) => s.sample),
  }
}
