import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { checkContactSource, specification, packetReference } from './physics/certificate.js'
import { motionWindows, supportMotionSchema, type SupportMotion } from './support-motion.js'
import { literals, vectorSchema } from './physics/lean-values.js'
import { exportDirectory } from './workspace.js'

const xy = z.tuple([z.number(), z.number()])
const radiusMm = z.number().positive()
const infeasible = z.literal('infeasible')
const contact = z.strictObject({ pointXY: xy, forceN: z.array(z.number()).length(3) })
const patch = z.strictObject({
  object: z.string().min(1),
  points: z.array(xy).max(512),
  limitN: z.number().nonnegative(),
})
function distinct(ps: { object: string }[]) {
  return new Set(ps.map((p) => p.object)).size === ps.length
}
const evidence = z.union([
  z.strictObject({
    status: z.literal('feasible'),
    radiusMm,
    contacts: z.array(contact).min(1).max(6),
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
const supportedSample = sampleSchema.extend({
  spinTorqueNmm: vectorSchema,
  evidence: z.union([
    evidence,
    z.strictObject({
      status: z.literal('feasible'),
      radiusMm,
      patches: z
        .array(patch.extend({ contacts: z.array(contact).max(6) }))
        .min(1)
        .max(64)
        .refine(distinct),
    }),
    z.strictObject({
      status: infeasible,
      radiusMm,
      separator: z.array(z.number()).length(5),
      gap: z.number().positive(),
      threshold: z.number(),
      patches: z
        .array(patch.extend({ lower: z.number() }))
        .min(1)
        .max(64)
        .refine(distinct),
    }),
    z.strictObject({ status: z.literal('tipping'), edgeXY: z.tuple([xy, xy]) }),
  ]),
})
const observedSample = z.union([
  supportedSample,
  z.strictObject({
    sample: sampleSchema.shape.sample,
    normalN: z.number().nonpositive(),
    shearXYN: xy,
    momentAtReferenceNmm: vectorSchema,
    spinTorqueNmm: vectorSchema,
    staticFriction: sampleSchema.shape.staticFriction,
    evidence: z.strictObject({ status: z.literal('noCompression') }),
  }),
])
export type SupportObservation = z.input<typeof sampleSchema>
export type MotionObservation = z.input<typeof observedSample>
const schema = z.strictObject({
  version: z.literal(1),
  axis: z.enum(['seconds', 'tick']),
  unchecked: z.array(z.number().nonnegative()).max(64),
  samples: z.array(sampleSchema).min(1).max(64),
})
const versions = z.discriminatedUnion('version', [
  schema,
  schema.extend({
    version: z.literal(2),
    motion: supportMotionSchema,
    samples: z.array(observedSample).min(1).max(64),
  }),
])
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
function statement(
  sample: SupportObservation | MotionObservation,
  index: number,
  window?: ReturnType<typeof motionWindows>[number],
) {
  if ('momentAtReferenceNmm' in sample) {
    if (!window) throw Error('Nonpositive reaction requires sampled motion')
    const { normalN, shearXYN, momentAtReferenceNmm, spinTorqueNmm } = sample
    const force = [...shearXYN, normalN]
    const encoded = literals([...window.values, ...force, ...momentAtReferenceNmm, ...spinTorqueNmm])
    const args = [
      encoded.scale,
      encoded.vector(force),
      encoded.vector(momentAtReferenceNmm),
      window.encode(encoded, spinTorqueNmm),
    ]
    return (
      'theorem supportMotion' +
      index +
      ' : SupportMotion.noCompression ' +
      args.join(' ') +
      ' = true := by decide +kernel'
    )
  }
  const { polygonXY, loadXY, normalN, shearXYN, yawMomentNmm, staticFriction, evidence: f } = sample
  const values = [...polygonXY.flat(), ...loadXY, normalN, ...shearXYN, yawMomentNmm, staticFriction]
  if ('patches' in f) {
    values.push(f.radiusMm)
    if (f.status === 'infeasible') values.push(...f.separator, f.gap, f.threshold)
    for (const p of f.patches) {
      values.push(...p.points.flat(), p.limitN)
      if ('lower' in p) values.push(p.lower)
      else for (const c of p.contacts) values.push(...c.pointXY, ...c.forceN)
    }
  } else if (f.status === 'feasible') {
    values.push(f.radiusMm)
    for (const c of f.contacts) values.push(...c.pointXY, ...c.forceN)
  } else if ('separator' in f) values.push(f.radiusMm, ...f.separator, f.gap, ...(f.edgeXY ?? []).flat())
  else if (f.status === 'tipping') values.push(...f.edgeXY.flat())
  const spin = 'spinTorqueNmm' in sample ? sample.spinTorqueNmm : []
  if (window) values.push(...window.values, ...spin)
  const encoded = literals(values)
  const { scale, literal: n, vector: v } = encoded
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
  const contacts = (cs: z.infer<typeof contact>[]) =>
    '[' +
    cs
      .map(
        ({ pointXY, forceN }) => '⟨' + [v(pointXY), v(forceN.slice(0, 2)), n(forceN[2])].join(',') + '⟩',
      )
      .join(',') +
    ']'
  let predicate: string
  const edge = f.status === 'tipping' ? points(f.edgeXY) : '[]'
  if (f.status === 'tipping') predicate = 'SupportMotion.outside ' + demand + ' ' + edge
  else if ('patches' in f) {
    const groups = f.patches.map(
      (p) =>
        '⟨' +
        [points(p.points), n(p.limitN), 'lower' in p ? n(p.lower) : contacts(p.contacts)].join(',') +
        '⟩',
    )
    const args =
      f.status === 'feasible'
        ? ['SupportEvidence.shared', demand, n(f.radiusMm)]
        : [
            'SupportEvidence.sharedExcluded',
            demand,
            n(f.radiusMm),
            n(f.gap),
            v(f.separator),
            n(f.threshold),
          ]
    predicate = args.join(' ') + ' [' + groups.join(',') + ']'
  } else if (f.status === 'feasible') {
    predicate = 'SupportEvidence.feasible ' + demand + ' ' + n(f.radiusMm) + ' ' + contacts(f.contacts)
  } else if ('separator' in f) {
    predicate = [
      'SupportEvidence.excluded',
      demand,
      n(f.radiusMm),
      n(f.gap),
      v(f.separator),
      points(f.edgeXY ?? []),
    ].join(' ')
  } else predicate = 'SupportEvidence.excessive ' + demand
  return (
    (window
      ? 'theorem supportMotion' +
        index +
        ' : SupportMotion.accepts ' +
        demand +
        ' ' +
        window.encode(encoded, spin) +
        ' ' +
        edge +
        ' = true := by decide +kernel\n'
      : '') +
    'theorem supportFriction' +
    index +
    ' : ' +
    predicate +
    ' = true := by decide +kernel'
  )
}

async function compile(packet: unknown) {
  const parsed = versions.parse(packet)
  const { samples, axis, unchecked } = parsed
  if (
    samples.reduce(
      (n, s) =>
        n +
        ('polygonXY' in s ? s.polygonXY.length : 0) +
        ('patches' in s.evidence ? s.evidence.patches.reduce((a, p) => a + p.points.length, 0) : 0),
      0,
    ) > 2048
  )
    throw Error('Support proof exceeds 2048 vertices')
  const windows =
    parsed.version === 2
      ? motionWindows(
          parsed.motion,
          axis,
          samples.map((s) => s.sample),
          unchecked,
        )
      : undefined
  const specs = [await specification('SupportEvidence')]
  if (windows) {
    for (const name of ['Contact', 'Balance', 'Carrier', 'SupportMotion'] as const)
      specs.push((await specification(name)).replace(/^import Std\n/, ''))
  }
  const source = [
    ...specs,
    'set_option maxRecDepth 4096',
    ...samples.map((s, i) => statement(s, i, windows?.[i])),
  ].join('\n')
  return { source, version: parsed.version }
}

export async function supportFrictionSource(packet: unknown) {
  return (await compile(packet)).source
}

export async function verifySupportFriction(packet: unknown) {
  const { source, version } = await compile(packet)
  return { ...(await checkContactSource(source)), version }
}

export async function exportSupportProof(
  samples: MotionObservation[],
  motion: SupportMotion,
  axis: string,
  unchecked: number[],
  check: z.output<typeof frictionCheck>,
) {
  if (!samples.length) {
    if (typeof check === 'object') throw Error('No support evidence for pinned replay')
    return { status: 'noEvidence' as const, unchecked, samples: [], tipping: [], noCompression: [] }
  }
  const packet = { version: 2, axis, unchecked, samples, motion }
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
    version: packet.version,
    observations,
    proof,
    sha256: digest,
    leanSha256,
    unchecked,
    samples: samples.map((s) => s.sample),
    jointSamples: samples.filter((s) => 'patches' in s.evidence).map((s) => s.sample),
    noCompression: samples.filter((s) => s.evidence.status === 'noCompression').map((s) => s.sample),
    tipping: samples.filter((s) => s.evidence.status === 'tipping').map((s) => s.sample),
  }
}
