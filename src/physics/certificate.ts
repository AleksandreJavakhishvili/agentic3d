import { geometrySchema, geometryStatements, type ContactGeometry } from './geometry-certificate.js'
import { assembly, type Assembly } from './assembly-certificate.js'
import {
  captureMaterials,
  contactMaterials,
  materialLiteral,
  materialValues,
  validateMaterials,
  type ContactMaterials,
} from './material-certificate.js'
import { impactFormulas, compileFormulas } from './impact-formulas.js'
import {
  defaultVelocityToleranceMmS,
  impactLaws,
  impactReading,
  impactStatements,
  type ImpactReading,
} from './impact-laws.js'
import {
  fiberData,
  fiberSelection,
  fiberStatement,
  type FiberProbe,
  type FiberData,
} from './fiber-certificate.js'
import {
  mechanicalData,
  mechanicalStatements,
  observeMechanical,
  type MechanicalData,
  type MechanicalProbe,
} from './mechanical-certificate.js'
import {
  carrierData,
  carrierPredicate,
  type CarrierData,
  type CarrierProbe,
} from './carrier-certificate.js'
import { id } from '../id.js'
import type { SweepSample } from './rigid-crossing.js'
import { sweepPredicate } from './sweep-certificate.js'
import { literals, vectorSchema as vec } from './lean-values.js'
import { balanceStatements, captureReactions, endpointSchema } from './balance-certificate.js'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile, writeFile, lstat, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../digest.js'
import { simulationTick } from '../motion.js'
import type { Scene } from '../types.js'
import { exportDirectory, local, root } from '../workspace.js'
import type { ContactSample, ContactDetails, ContactEnd } from './impact-audit.js'
import { contactPair } from './monitor.js'

const selection = z.strictObject({
  tick: simulationTick.min(1),
  velocityToleranceMmS: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'Normal closure and sticking tolerance in mm/s for impact laws. Defaults to 0.0001. Zero requires exact closure.',
    ),
  geometry: z
    .literal(true)
    .optional()
    .describe(
      'Check contact points, overlap, support planes and a shared point against native primitive poses with Lean.',
    ),
  materials: z
    .literal(true)
    .optional()
    .describe(
      'Reconstruct friction and restitution from native rigid material pairs. Automatic for speed-dependent rebound.',
    ),
  formulas: impactFormulas
    .optional()
    .describe(
      'Check each selected native rigid point or one swept fiber impact. At most 256 formula evaluations per certificate.',
    ),
  laws: impactLaws
    .optional()
    .describe(
      'Additional laws for the selected swept fiber impulse. Requires an actual approaching contact.',
    ),
  fiber: fiberSelection
    .optional()
    .describe(
      'Check a CCD link against a sphere or a non-turning box or cylinder on either backend. Use a zero-based link and one-based substep (default 1).',
    ),
  mechanical: z
    .literal(true)
    .optional()
    .describe(
      'Recompute energies from rigid and strand state on either backend. Defaults to the last substep. Exclusive of carrier and contact filters.',
    ),
  carrier: id
    .optional()
    .describe(
      'Check all fiber impulses on this native dynamic body at every substep of the selected tick. Exclusive of contact filters.',
    ),
  pair: contactPair.optional(),
  substep: z.int().positive().optional(),
  subdivision: z.int().positive().optional(),
  point: z.int().nonnegative().optional(),
  sweeps: z
    .boolean()
    .optional()
    .describe(
      'Check first entry for native sphere pairs that triggered a CCD split. Requires at least one matching split.',
    ),
  balances: z
    .union([z.boolean(), z.literal('inertia')])
    .optional()
    .describe(
      'Include all bodies in each subdivision. Use "inertia" to reconstruct linear and angular momentum from collider properties. Cannot filter by pair or point.',
    ),
})
export const certificateSchema = selection
  .extend({ check: z.boolean().optional() })
  .describe(
    'Export a swept fiber check, mechanical energy check, carrier check or up to 256 native contact points as JSON and Lean assertions. Set check to true to run local Lean.',
  )

function statement(
  sample: ContactSample,
  index: number,
  formulas: ReturnType<typeof compileFormulas>,
  materials?: ContactMaterials,
) {
  const pair = materials ? sample.pair.map((name) => materials[name]) : []
  const params = [sample.mu, sample.restitution, sample.threshold]
  const vectors = [sample.normal, sample.before, sample.after, sample.impulse]
  const { scale, literal, vector } = literals([
    ...params,
    ...vectors.flat(),
    ...formulas.constants,
    ...pair.flatMap(materialValues),
  ])
  const args = [scale, ...params.map(literal), ...vectors.map(vector)]
  if (!formulas.checks.length && !materials)
    return `theorem contact${index} : Contact.accepts ${args.join(' ')} = true := by decide +kernel`
  return [
    `namespace Point${index}`,
    `def measured : RigidReading := ⟨${args.join(', ')}⟩`,
    ...(materials
      ? [
          `theorem material${index} : Material.accepts measured ${pair.map((m) => materialLiteral(m, literal)).join(' ')} = true := by decide +kernel`,
        ]
      : []),
    `theorem contact${index} : measured.accepts = true := by decide +kernel`,
    ...formulas.checks.map((check) => check.statement(literal, index)),
    `end Point${index}`,
  ].join('\n')
}

type Filter = z.output<typeof certificateSchema>
const sampleSchema = z.strictObject({
  tick: simulationTick.min(1),
  substep: z.int().positive(),
  subdivision: z.int().positive(),
  point: z.int().nonnegative(),
  pair: contactPair,
  geometry: geometrySchema.optional(),
  ends: z.tuple([endpointSchema, endpointSchema]).optional(),
  sweep: z
    .strictObject({
      p: vec,
      v: vec,
      a: vec,
      radius: z.number().positive(),
      fraction: z.number().gt(0).lt(1),
    })
    .optional(),
  normal: vec,
  before: vec,
  after: vec,
  impulse: vec,
  mu: z.number(),
  threshold: z.number(),
  restitution: z.number(),
})
const limit = 256
const packet = z.strictObject({
  version: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(7),
    z.literal(8),
    z.literal(9),
    z.literal(10),
    z.literal(11),
    z.literal(12),
    z.literal(13),
    z.literal(14),
    z.literal(15),
    z.literal(16),
    z.literal(17),
    z.literal(18),
    z.literal(19),
    z.literal(20),
    z.literal(21),
    z.literal(22),
  ]),
  revision: z.int().positive(),
  sceneSha256: z.string().regex(/^[a-f0-9]{64}$/),
  filter: selection,
  samples: z.array(sampleSchema).max(limit),
  materials: contactMaterials.optional(),
  assemblies: z.record(id, assembly).optional(),
  carrier: carrierData.optional(),
  fiber: fiberData.optional(),
  impact: impactReading.optional(),
  mechanical: mechanicalData.optional(),
})

function matches(sample: ContactSample, { pair, tick, substep, subdivision, point }: Filter) {
  return (
    tick === sample.tick &&
    (substep === undefined || substep === sample.substep) &&
    (subdivision === undefined || subdivision === sample.subdivision) &&
    (point === undefined || point === sample.point) &&
    (!pair || pair.every((name) => sample.pair.includes(name)))
  )
}

// Keep regenerated certificate hashes stable across checkout line endings.
export async function specification(
  name:
    | 'Joint'
    | 'SupportEvidence'
    | 'SupportMotion'
    | 'Control'
    | 'VelocityDrive'
    | 'ExponentialControl'
    | 'JointInertia'
    | 'JointGeometry'
    | 'JointPose'
    | 'SliderPose'
    | 'HingePose'
    | 'JointClock'
    | 'JointMotion'
    | 'JointDrift'
    | 'JointCorrection'
    | 'JointSetup'
    | 'Motor'
    | 'Contact'
    | 'Sweep'
    | 'Inertia'
    | 'CompoundImpact'
    | 'ContactGeometry'
    | 'Balance'
    | 'RotationReaction'
    | 'ConstrainedCarrier'
    | 'ConstrainedJoint'
    | 'Carrier'
    | 'Mechanical'
    | 'Transfer'
    | 'Fiber'
    | 'FiberSolid'
    | 'Material'
    | 'RigidReading'
    | 'ImpactLaw',
) {
  const text = await readFile(join(root, 'verification/lean', name + '.lean'), 'utf8')
  return text.replaceAll('\r\n', '\n')
}

// Only numeric literals and a locally computed digest enter the Lean file.
// Always use the local specification when checking an outside observation.
function readObservations(data: string) {
  const parsed = packet.parse(JSON.parse(data))
  const { version, filter, samples, carrier, mechanical, fiber, impact, materials } = parsed
  const formulas = validateSelection(filter)
  if (!!(filter.fiber && (filter.laws || filter.formulas)) !== !!impact || (impact && !fiber?.entry))
    throw Error('Impact laws require an observed fiber entry and impulse')
  if (
    !!filter.fiber !== !!fiber ||
    (fiber &&
      (filter.fiber?.entity !== fiber.entity ||
        filter.fiber.body !== fiber.body ||
        filter.fiber.link !== fiber.link ||
        filter.tick !== fiber.tick ||
        (filter.substep ?? 1) !== fiber.substep ||
        fiber.substep > fiber.substeps))
  )
    throw Error('Observation outside requested fiber filter')
  if (
    !!filter.mechanical !== !!mechanical ||
    (mechanical &&
      (mechanical.tick !== filter.tick ||
        mechanical.substep !== (filter.substep ?? mechanical.substeps)))
  )
    throw Error('Observation outside requested mechanical filter')
  if (
    !!filter.carrier !== !!carrier ||
    (fiber || carrier || mechanical ? samples.length !== 0 : samples.length === 0)
  )
    throw Error('Expected a carrier observation or at least one contact point')
  if (carrier && (carrier.body !== filter.carrier || carrier.tick !== filter.tick))
    throw Error('Observation outside requested carrier filter')
  if (!samples.every((sample) => matches(sample, filter)))
    throw Error('Observation outside requested contact filter')
  if (
    version !== packetVersion(filter, mechanical, fiber, samples, carrier) ||
    !!parsed.assemblies !==
      (samples.some((s) => s.ends?.some((e) => e.owner)) && filter.balances === 'inertia') ||
    samples.some((s) => !!s.geometry !== !!filter.geometry) ||
    samples.some((sample) => sample.sweep && !filter.sweeps) ||
    samples.some((sample) => !!sample.ends !== !!filter.balances)
  )
    throw Error('Invalid packet version, geometry, balance endpoints or sweep data')
  requireFormulaBudget(samples.length, formulas.checks.length)
  if (!!materials !== !!filter.materials) throw Error('Missing or unexpected contact materials')
  if (materials) validateMaterials(samples, materials)
  const points = new Set<string>()
  for (const { substep, subdivision, pair, point } of samples) {
    const key = JSON.stringify([substep, subdivision, ...pair.slice().sort(), point])
    if (points.has(key)) throw Error('Duplicate contact observation')
    points.add(key)
  }
  if (filter.sweeps && !samples.some((s) => s.sweep))
    throw Error('No sphere CCD splits matched the certificate request')
  return { parsed, formulas }
}

function requireFormulaBudget(sampleCount: number, formulaCount: number) {
  if (sampleCount * formulaCount > limit)
    throw Error(
      'More than 256 formula evaluations. Narrow the contact selection or request fewer formulas.',
    )
}

/** Evaluate comparisons on saved readings. This does not certify their origin or run Lean. */
export function diagnoseImpact(data: string, comparisons?: z.input<typeof impactFormulas>) {
  const { parsed, formulas } = readObservations(data)
  const { samples, impact, filter } = parsed
  if (!samples.length && !impact) throw Error('Expected rigid contacts or a recorded fiber impulse')
  const expressions = comparisons === undefined ? filter.formulas : impactFormulas.parse(comparisons)
  if (!expressions) throw Error('Supply formulas for this observation packet')
  const selected = comparisons === undefined ? formulas : compileFormulas(expressions, !impact)
  const points = impact ? 1 : samples.length
  requireFormulaBudget(points, selected.checks.length)
  return {
    status: 'unchecked' as const,
    observationsSha256: sha256(data),
    points,
    formulas: expressions,
    formulaChecks: selected.formulaChecks,
    formulaViolations: selected.diagnose(samples, impact),
  }
}

export async function contactSource(data: string) {
  const { parsed, formulas } = readObservations(data)
  const { filter, samples, revision, sceneSha256, carrier, mechanical, fiber, impact, materials } =
    parsed
  const inertia = filter.balances === 'inertia'
  const balance = filter.balances ? balanceStatements(samples, inertia, parsed.assemblies) : undefined
  const geometry = filter.geometry ? geometryStatements(samples, parsed.assemblies) : []
  const sweeps = samples.flatMap(({ sweep, normal }, i) =>
    // Rat reduction failures can look like an inconclusive decision. Only
    // report a rejection after the kernel has proved the opposite value.
    sweep
      ? [
          `def entry${i} := ${sweepPredicate(sweep, normal)}\ntheorem sweep${i} : entry${i} = true := by first | decide +kernel | (have bad : entry${i} = false := by decide +kernel; fail "Sweep predicate refuted")`,
        ]
      : [],
  )
  const raw = mechanical && mechanicalStatements('mechanical0', mechanical)
  const spec = await specification('Contact')
  const digest = sha256(data)
  const proof = impact
    ? impactStatements(filter.laws ?? [], impact, filter.velocityToleranceMmS, formulas)
    : undefined
  const source = [
    spec,
    `-- Observations SHA-256 ${digest}`,
    ...(balance || geometry.length ? [await specification('Balance')] : []),
    ...(inertia || geometry.length ? [await specification('Carrier')] : []),
    ...(geometry.length ? [await specification('ContactGeometry'), ...geometry] : []),
    ...(samples.length && (formulas.checks.length || materials)
      ? [await specification('RigidReading')]
      : []),
    ...(materials ? [await specification('Material')] : []),
    ...samples.map((sample, i) => statement(sample, i, formulas, materials)),
    ...(proof ? [await specification('ImpactLaw'), ...proof.statements] : []),
    ...(fiber
      ? [
          await specification('Fiber'),
          ...('solid' in fiber ? [await specification('FiberSolid')] : []),
          fiberStatement(fiber),
        ]
      : []),
    ...(raw
      ? [
          await specification('Balance'),
          await specification('Carrier'),
          await specification('Mechanical'),
          ...raw.definitions,
          raw.theorem,
          ...raw.impulseChecks,
          ...(raw.transferChecks.length
            ? [
                await specification('Transfer'),
                ...raw.transferDefs,
                ...raw.transferChecks,
                ...raw.closingChecks,
              ]
            : []),
        ]
      : []),
    ...(sweeps.length ? [(await specification('Sweep')).replace(/^import Std\n/, ''), ...sweeps] : []),
    ...(balance
      ? [
          ...(inertia ? [await specification('Inertia')] : []),
          ...(parsed.assemblies
            ? [await specification('Mechanical'), await specification('CompoundImpact')]
            : []),
          ...(balance.reactions ? [await specification('RotationReaction')] : []),
          ...balance.lines,
        ]
      : []),
    ...(carrier
      ? [
          await specification('Balance'),
          await specification('Carrier'),
          ...(carrier.rotationAxis
            ? [await specification('RotationReaction'), await specification('ConstrainedCarrier')]
            : []),
          ...carrier.samples.map(
            (sample, i) =>
              `theorem carrier${i} : ${carrierPredicate(carrier, sample)} = true := by decide +kernel`,
          ),
        ]
      : []),
    '',
  ].join('\n')
  return {
    source,
    sha256: digest,
    leanSha256: sha256(source),
    revision,
    sceneSha256,
    points: samples.length,
    ...(materials ? { materialChecks: samples.length } : {}),
    ...(formulas.checks.length
      ? { formulaChecks: formulas.formulaChecks, formulaViolations: formulas.diagnose(samples, impact) }
      : {}),
    ...(filter.laws
      ? {
          laws: filter.laws,
          velocityToleranceMmS: filter.velocityToleranceMmS ?? defaultVelocityToleranceMmS,
        }
      : {}),
    ...(fiber ? { fiberChecks: 1, substep: fiber.substep, entry: fiber.entry ?? null } : {}),
    ...(mechanical
      ? {
          mechanicalChecks: 1,
          ...(raw?.transferChecks.length
            ? { transferChecks: raw.transferChecks.length, closingChecks: raw.closingChecks.length }
            : {}),
          ...(raw?.impulseChecks.length ? { springChecks: raw.impulseChecks.length } : {}),
          ...(mechanical.suspension ? { springs: mechanical.suspension.links.length } : {}),
          substep: mechanical.substep,
          backend: mechanical.backend,
          solids: mechanical.solids.length,
          nodes: mechanical.layers.reduce((n, l) => n + l.nodes.length, 0),
        }
      : {}),
    ...(carrier
      ? {
          carrierChecks: carrier.samples.length,
          ...(carrier.rotationAxis ? { reactionChecks: carrier.samples.length } : {}),
          layers: carrier.samples[0].loads.map((l) => l.name),
        }
      : {}),
    ...(sweeps.length ? { sweepChecks: sweeps.length } : {}),
    ...(geometry.length ? { geometryChecks: geometry.length } : {}),
    ...(balance?.reactions ? { reactionChecks: balance.reactions } : {}),
    ...(balance?.arms ? { armChecks: balance.arms } : {}),
    ...(balance && inertia ? { inertiaChecks: balance.bodies } : {}),
    ...(balance ? { bodyChecks: balance.bodies, energyChecks: balance.groups } : {}),
    filter,
  }
}

// Production checks always compare the local diagnostics with Lean's verdict.
// A failed built-in law can precede formula checks, so only compare a
// rejection when Lean identifies a specific custom formula.
export async function checkContactPacket(packet: Awaited<ReturnType<typeof contactSource>>) {
  const result = await checkContactSource(packet.source, packet.formulaChecks)
  const violations = packet.formulaViolations ?? []
  if (
    (result.status === 'verified' && violations.length) ||
    (result.status === 'rejected' &&
      result.failedCheck === 'formula' &&
      !violations.some((v) => v.name === result.failedFormula))
  ) {
    return {
      status: 'error' as const,
      checker: result.checker,
      message: 'Formula evaluation disagrees with Lean. Inspect the observations and generated proof.',
    }
  }
  return result
}

export async function checkContactSource(source: string, formulas?: { name: string }[]) {
  const dir = await mkdtemp(join(tmpdir(), 'agentic3d-lean-'))
  let checker: string | undefined
  try {
    const lean = join(dir, 'Observed.lean')
    await writeFile(lean, source)
    const run = promisify(execFile)
    const options = { cwd: join(root, 'verification/lean'), timeout: 60000, maxBuffer: 4 * 1024 * 1024 }
    const bundled = join(
      root,
      '.local',
      'lean-4.24.0',
      'bin',
      process.platform === 'win32' ? 'lean.exe' : 'lean',
    )
    const executable = existsSync(bundled) ? bundled : 'lean'
    checker = (await run(executable, ['--version'], options)).stdout.trim()
    await run(executable, ['-DwarningAsError=true', lean], options)
    return { status: 'verified' as const, checker }
  } catch (error) {
    const e = error as Error & { stdout?: string; stderr?: string }
    const message = (e.stdout || e.stderr || e.message).trim()
    const hit =
      /Observed\.lean:(\d+):\d+: error: (?:Tactic .decide. proved that the proposition|Sweep predicate refuted|Mechanical predicate refuted|Transfer predicate refuted)/.exec(
        message,
      )
    const index =
      hit &&
      /^theorem (supportMotion|supportFriction|jointPositionCorrection|jointRotationCorrection|jointSpeed|jointSpin|jointStart|jointDisplacement|jointTurn|jointClock|jointSetup|jointLinear|jointAngular|jointGeometry|jointInertia|jointControl|jointBody|joint|contact|geometry|material|relative|body|reaction|inertia|arm|energy|sweep|carrier|mechanical|spring|transfer|closing|fiber|coverage|normalClosure|coulomb|passivity|formula|rigidFormula)(\d+)(?:_(\d+))? :/.exec(
        source.split('\n')[Number(hit[1]) - 1] ?? '',
      )
    if (index?.[1] === 'coverage')
      return {
        status: 'inconclusive' as const,
        checker,
        message:
          'Fiber clearance remains unresolved within the proof budget. Reduce the substep duration.',
      }
    if (index)
      return {
        status: 'rejected' as const,
        checker,
        failedSample: index[1] === 'formula' ? 0 : Number(index[2]),
        failedCheck: index[1] === 'rigidFormula' ? 'formula' : index[1],
        ...(index[1] === 'formula' || index[1] === 'rigidFormula'
          ? {
              failedFormulaIndex: Number(index[3] ?? index[2]),
              failedFormula: formulas?.[Number(index[3] ?? index[2])]?.name,
            }
          : {}),
        ...(index[3] !== undefined && index[1] !== 'rigidFormula'
          ? { failedEndpoint: Number(index[3]) }
          : {}),
        message: message.slice(0, 2000),
      }
    return { status: 'error' as const, checker, message: message.slice(0, 2000) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function packetVersion(
  filter: Filter,
  mechanical?: MechanicalData,
  fiber?: FiberData,
  samples: { ends?: ContactEnd[] }[] = [],
  carrier?: CarrierData,
) {
  if (carrier?.rotationAxis) return 22
  if (samples.some((s) => s.ends?.some((e) => e.rotationAxis))) return 21
  if (filter.geometry) return 20
  if (samples.some((s) => s.ends?.some((e) => e.owner))) return 19
  if (mechanical?.solids.some((b) => b.assembly)) return 18
  if (filter.materials) return 17
  if (filter.balances === 'inertia') return 16
  if (filter.formulas) return filter.fiber ? 14 : 15
  if (filter.laws) return 13
  if (filter.fiber) return fiber && 'solid' in fiber ? 12 : 11
  if (mechanical?.layers.some((l) => l.bending)) return 10
  if (mechanical?.suspension?.transfers)
    return mechanical.suspension.links.some((l) => l.integrator) ? 9 : 8
  if (mechanical?.suspension) return mechanical.suspension.links[0].solve ? 7 : 6
  return filter.mechanical ? 5 : filter.carrier ? 4 : filter.sweeps ? 3 : filter.balances ? 2 : 1
}

function validateSelection(filter: Filter) {
  if (filter.geometry && (filter.mechanical || filter.fiber || filter.carrier))
    throw Error('Geometry requires native rigid contact points')
  if (filter.materials && (filter.mechanical || filter.carrier || filter.fiber))
    throw Error('Materials require native rigid contact points')
  if (filter.velocityToleranceMmS !== undefined && !filter.laws?.some((name) => name !== 'passivity'))
    throw Error('Velocity tolerance requires normalClosure or coulomb')
  if (filter.formulas && (filter.mechanical || filter.carrier))
    throw Error('Impact formulas require contact points or a fiber selection')
  if (filter.laws && !filter.fiber) throw Error('Impact laws require a fiber selection')
  if (
    filter.fiber &&
    Object.keys(filter).some(
      (key) => !['tick', 'substep', 'fiber', 'laws', 'formulas', 'velocityToleranceMmS'].includes(key),
    )
  )
    throw Error('Fiber certificates allow only tick, substep, fiber, laws and formulas filters')
  if (
    filter.mechanical &&
    (filter.carrier ||
      filter.pair ||
      filter.balances ||
      filter.sweeps ||
      filter.subdivision ||
      filter.point !== undefined)
  )
    throw Error('Mechanical certificates allow only tick and substep filters')
  if (
    filter.carrier &&
    (filter.pair ||
      filter.balances ||
      filter.sweeps ||
      filter.substep ||
      filter.subdivision ||
      filter.point !== undefined)
  )
    throw Error('Carrier certificates cannot include rigid contact filters')
  if (filter.balances) requireComplete(filter)
  return compileFormulas(filter.formulas, !filter.fiber)
}

function requireComplete(filter: Filter) {
  if (filter.pair || filter.point !== undefined)
    throw Error('Balance checks require all points and pairs in each subdivision')
}

export function contactCertificate({ check, ...filter }: Filter, steps: number) {
  if (filter.tick > steps) throw Error('Certificate tick exceeds simulation steps')
  validateSelection(filter)
  let impact: ImpactReading | undefined
  let fiber: FiberData | undefined
  const fiberProbe: FiberProbe | undefined = filter.fiber
    ? {
        ...filter.fiber,
        tick: filter.tick,
        substep: filter.substep ?? 1,
        impact:
          filter.laws || filter.formulas
            ? (reading) => {
                impact = reading
              }
            : undefined,
        record(sample) {
          fiber = sample
        },
      }
    : undefined
  let mechanical: MechanicalData | undefined
  const mechanicalProbe: MechanicalProbe | undefined = filter.mechanical
    ? {
        tick: filter.tick,
        substep: filter.substep,
        record(scene, world, r) {
          mechanical = observeMechanical(scene, world, r)
        },
      }
    : undefined
  let carrier: CarrierData | undefined
  const carrierProbe: CarrierProbe | undefined = filter.carrier
    ? {
        name: filter.carrier,
        tick: filter.tick,
        record(sample, properties, count) {
          carrier ??= { ...properties, body: this.name, tick: this.tick, substeps: count, samples: [] }
          carrier.samples.push(sample)
        },
      }
    : undefined
  const assemblies: Record<string, Assembly> = {}
  const samples: (ContactSample & {
    ends?: ReturnType<ContactDetails>
    sweep?: SweepSample
    geometry?: ContactGeometry
  })[] = []
  function record(
    sample: ContactSample,
    details?: ContactDetails,
    sweep?: SweepSample,
    geometry?: () => ContactGeometry,
  ) {
    if (!matches(sample, filter)) return
    if (filter.geometry && !geometry)
      throw Error(
        'Selected contact has no primitive geometry certificate. Mesh contact geometry is unsupported.',
      )
    if (samples.length === limit)
      throw Error(
        filter.balances
          ? 'More than 256 matching contact points. Narrow balances by substep or subdivision.'
          : 'More than 256 matching contact points. Narrow certificate by pair, substep, subdivision or point.',
      )
    samples.push({
      ...sample,
      ...(geometry ? { geometry: geometry() } : {}),
      ...(filter.balances
        ? {
            ends: details?.(filter.balances === 'inertia', assemblies),
          }
        : {}),
      ...(filter.sweeps && sweep ? { sweep } : {}),
    })
  }
  if (filter.geometry) record.geometryTick = filter.tick
  function serialize(revision: number, scene: Scene) {
    if (carrierProbe && !carrier) throw Error('No carrier observations before simulation ended')
    if (mechanicalProbe && !mechanical) throw Error('No mechanical observation before simulation ended')
    if (filter.fiber && (filter.laws || filter.formulas) && !impact)
      throw Error('No approaching swept impulse on the selected link for impact laws')
    if (fiberProbe && !fiber) throw Error('No fiber observation before simulation ended')
    if (!fiber && !carrier && !mechanical && !samples.length)
      throw Error('No contact points matched the certificate request before simulation ended')
    if (filter.balances) captureReactions(samples)
    const materials = captureMaterials(scene, samples, filter.materials)
    const selection = materials ? { ...filter, materials: true as const } : filter
    return (
      JSON.stringify(
        {
          version: packetVersion(selection, mechanical, fiber, samples, carrier),
          assemblies: Object.keys(assemblies).length ? assemblies : undefined,
          revision,
          sceneSha256: sha256(JSON.stringify(scene)),
          filter: selection,
          samples,
          materials,
          carrier,
          mechanical,
          fiber,
          impact,
        },
        null,
        filter.balances || materials || carrier || mechanical ? undefined : 2,
      ) + '\n'
    )
  }
  return {
    record,
    probes: {
      carrierProbe,
      mechanicalProbe,
      fiberProbe,
      onContact: carrierProbe || mechanicalProbe || fiberProbe ? undefined : record,
    },
    serialize,
    async write(revision: number, scene: Scene) {
      return exportPacket(serialize(revision, scene), check)
    },
  }
}

async function exportPacket(data: string, check?: boolean) {
  const packet = await contactSource(data)
  const { source, ...info } = packet
  const dir = await exportDirectory(info.revision)
  const lean = join(dir, 'Observed.lean'),
    observations = join(dir, 'observations.json')
  await Promise.all([writeFile(lean, source), writeFile(observations, data)])
  const result = check ? await checkContactPacket(packet) : { status: 'unchecked' as const }
  return { ...info, packetId: basename(dir), observations, lean, ...result }
}

const maxBytes = 1024 * 1024
export async function readObservationFile(path: string) {
  if (!path) throw Error('Supply observations.json')
  const file = await stat(path)
  if (!file.isFile() || file.size > maxBytes) throw Error('Expected a JSON file of at most 1 MiB')
  return readFile(path, 'utf8')
}

export const packetReference = {
  packetId: z
    .string()
    .regex(/^r[1-9][0-9]{0,15}-[a-zA-Z0-9_-]{6}$/)
    .describe('Workspace packetId from a simulation certificate or another review.'),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe('Expected SHA-256 of the original observation file.'),
}
export const reviewImpactShape = {
  ...packetReference,
  formulas: impactFormulas,
  mode: z
    .enum(['append', 'replace'])
    .default('append')
    .describe('Append preserves all prior comparisons. Replace changes only custom formulas.'),
  check: z
    .boolean()
    .default(true)
    .describe('Run Lean. False exports an unchecked candidate and local diagnostics.'),
}

export async function readWorkspacePacket(input: z.output<z.ZodObject<typeof packetReference>>) {
  const dir = join(local, 'exports', input.packetId)
  const file = join(dir, 'observations.json')
  if (!(await lstat(dir)).isDirectory() || !(await lstat(file)).isFile())
    throw Error('Expected a workspace observation packet')
  const data = await readObservationFile(file)
  if (sha256(data) !== input.sha256) throw Error('Observation SHA-256 mismatch')
  return { dir, data }
}
export async function reviewImpact(input: z.output<z.ZodObject<typeof reviewImpactShape>>) {
  const { data } = await readWorkspacePacket(input)
  const parent = await contactSource(data)
  if (!input.packetId.startsWith('r' + parent.revision + '-')) throw Error('Packet revision mismatch')
  const previous = parent.filter.formulas ?? []
  const formulas =
    input.mode === 'append' ? impactFormulas.parse([...previous, ...input.formulas]) : input.formulas
  // Reuse the captured values verbatim, even when schema parsing supplies defaults.
  const child = JSON.parse(data)
  if (!child.samples.length && !child.impact)
    throw Error('Expected rigid contacts or a recorded fiber impulse')
  child.filter.formulas = formulas
  child.version = packetVersion(child.filter, undefined, undefined, child.samples)
  const candidate = JSON.stringify(child) + '\n'
  if (Buffer.byteLength(candidate) > maxBytes) throw Error('Candidate exceeds 1 MiB')
  const certificate = await exportPacket(candidate, input.check)
  const review = {
    mode: input.mode,
    parent: { packetId: input.packetId, sha256: parent.sha256, formulas: previous },
    candidate: { packetId: certificate.packetId, sha256: certificate.sha256, formulas },
  }
  const manifest = join(local, 'exports', certificate.packetId, 'review.json')
  await writeFile(manifest, JSON.stringify(review, null, 2) + '\n')
  return { review, manifest, certificate }
}
