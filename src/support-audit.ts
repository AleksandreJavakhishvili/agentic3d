import { checkFootprintFriction, proportionalContacts } from './support-friction.js'
import { frictionCheck, exportSupportProof, type MotionObservation } from './support-certificate.js'
import { motionTimes, type SupportFrame } from './support-motion.js'
import { inspectMass } from './physics.js'
import { evaluate } from './scene.js'
import { supportReview } from './support-review.js'
import { boundsReader } from './world-geometry.js'
import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { auditFrames, sampleShape } from './audit-frames.js'
import { expandedPhysics } from './game/prefabs.js'
import { id } from './id.js'
import { footprintShape, measureSupport, playbackFootprint } from './support.js'
import {
  frictionDemand,
  inertialReactionBatch,
  rigidOrientation,
  physicalInertia,
  type LoadPose,
} from './support-forces.js'
import { decodePlayback, samplePlayback, type playbackFrames } from './playback-audit.js'
import { sha256 } from './digest.js'
import type { Frame, Scene } from './types.js'

const tensor = z
  .array(z.number())
  .length(9)
  .refine(physicalInertia, 'Expected a symmetric, physically realizable positive inertia tensor')
const load = z.strictObject({
  object: id,
  kg: z.number().positive().optional().describe('Defaults to the dynamic body mass in kg'),
  inertiaKgMm2: z
    .union([z.literal('fitted'), tensor])
    .optional()
    .describe(
      'Inertial audits only. Include rotation using fitted dynamic mass properties or a column-major local inertia tensor about the center. Defaults to a point mass.',
    ),
  centerMm: z
    .tuple([z.number(), z.number(), z.number()])
    .optional()
    .describe(
      'Local offset from object origin in mm, rotated without scaling. Defaults to the compound center of mass or the object bounds center.',
    ),
})
const staticFriction = z
  .number()
  .nonnegative()
  .optional()
  .describe(
    'Shared coefficient at the support plane. Inertial audits check shear and yaw together. Omit to report demand only.',
  )
export const supportAuditShape = {
  normalLimitsN: z
    .record(id, z.number().nonnegative())
    .refine((v) => Object.keys(v).length > 0, 'Specify a support limit')
    .optional()
    .describe(
      'Maximum normal force in newtons by support name. Check all specified limits together. Unlisted supports have no cap.',
    ),

  loadSharing: z
    .boolean()
    .optional()
    .describe(
      'Estimate separate normal force ranges and one possible split in N. Requires equilibrium or inertial loads. Excludes shear and yaw constraints.',
    ),
  ...footprintShape,
  ...sampleShape,
  loads: z.array(load).min(1).max(64),
  inertial: z
    .strictObject({
      gravityMmS2: z
        .tuple([z.number(), z.number(), z.number()])
        .describe('Actual world gravity in mm/s². Acceleration is estimated separately per load.'),
      staticFriction,
      checkFriction: frictionCheck
        .optional()
        .describe(
          'Check with Lean. Use true to export or supply prior hashes to pin replay. Requires staticFriction. At most 64 interior samples and 2048 total hull vertices.',
        ),
    })
    .optional()
    .describe(
      'Estimate reactions from translation and optional spin at interior samples. Requires at least three times or replay ticks. Excludes equilibrium.',
    ),
  equilibrium: z
    .strictObject({
      effectiveGravityMmS2: z
        .tuple([z.number(), z.number(), z.number().negative()])
        .describe('World gravity minus imposed translational acceleration in mm/s². Z must point down.'),
      staticFriction,
    })
    .optional()
    .describe('Check quasi-static load transfer under a uniform effective gravity.'),
  review: z
    .boolean()
    .default(false)
    .describe('Export an offline HTML scrubber with projected loads and support hulls'),
  summaryOnly: z
    .boolean()
    .default(false)
    .describe('Only return the first failure and lowest finite margin rows'),
  minMargin: z.number().nonnegative().default(0),
  minContacts: z
    .int()
    .positive()
    .optional()
    .describe('Minimum seated supports. Defaults to all. Embedded supports always fail.'),
}
const schema = z.strictObject(supportAuditShape)
type Options = z.output<typeof schema>

function equilibriumForces(totalKg: number, input: NonNullable<Options['equilibrium']>) {
  const { effectiveGravityMmS2, staticFriction } = input
  const [x, y, z] = effectiveGravityMmS2
  const normalN = totalKg * (-z / 1000)
  if (!(normalN > 0)) throw Error('Invalid equilibrium force')
  return {
    effectiveGravityMmS2,
    ...frictionDemand(normalN, totalKg * (Math.hypot(x, y) / 1000), staticFriction),
  }
}

export type SupportSample = {
  polygon: [number, number][]
  load: [number, number]
  accelerationFactor?: number
}
export const glbSupportShape = {
  loadSharing: supportAuditShape.loadSharing,
  normalLimitsN: supportAuditShape.normalLimitsN,
  ...footprintShape,
  loads: z
    .array(
      z.strictObject({
        object: id,
        kg: z.number().positive(),
        inertiaKgMm2: tensor
          .optional()
          .describe(
            'Local column-major tensor about the bounds center. Use kg mm² and the GLB mesh axes.',
          ),
      }),
    )
    .min(1)
    .max(64),
  inertial: supportAuditShape.inertial.unwrap().omit({ checkFriction: true }),
  minMargin: supportAuditShape.minMargin,
  minContacts: supportAuditShape.minContacts,
  summaryOnly: supportAuditShape.summaryOnly,
  hz: z
    .number()
    .positive()
    .max(1000)
    .default(120)
    .describe(
      'Approximate playback rate. Rounds to a whole number of intervals across the exported clip.',
    ),
}
export const playbackOptions = z.strictObject({ ...glbSupportShape, review: supportAuditShape.review })
export async function auditGlbSupport(
  bytes: Uint8Array,
  input: z.input<typeof playbackOptions>,
  module?: WebAssembly.Module,
) {
  const { hz, ...args } = playbackOptions.parse(input)
  const playback = await prepareGlbSupport(bytes, args, module)
  return { ...(await playback.check(hz)), sha256: sha256(bytes), duration: playback.duration }
}

export async function prepareGlbSupport(
  bytes: Uint8Array,
  args: Omit<z.output<typeof playbackOptions>, 'hz'>,
  module?: WebAssembly.Module,
) {
  const selected = new Set([...args.objects, ...args.loads.map((l) => l.object)])
  const rotating = new Set(args.loads.filter((l) => l.inertiaKgMm2).map((l) => l.object))
  const clip = await decodePlayback(bytes, selected, module, true)
  return {
    duration: clip.duration,
    async check(hz: number) {
      const source = samplePlayback(clip, hz, module, rotating)
      return { ...(await auditSupport(source, args)), hz: source.hz }
    },
  }
}

export async function auditSupport(
  source: Scene | Awaited<ReturnType<typeof playbackFrames>>,
  args: Options,
  observer?: {
    footprint?: (sample: SupportSample) => void
    pose?: (model: Frame['model'], seconds: number) => void
  },
) {
  const { objects, loads, minMargin, minContacts = objects.length } = args
  if (new Set(objects).size !== objects.length) throw Error('Select distinct support objects')
  if (minContacts > objects.length) throw Error('minContacts exceeds support count')
  if (new Set(loads.map((l) => l.object)).size !== loads.length) throw Error('Duplicate load object')
  const scene = 'frames' in source ? undefined : source
  const bodies = scene ? expandedPhysics(scene)?.bodies : undefined
  const fitNames = loads
    .filter(({ object, centerMm, kg, inertiaKgMm2 }) => {
      if (inertiaKgMm2 && !args.inertial) throw Error('Inertia requires an inertial audit')
      if (inertiaKgMm2 === 'fitted') {
        if (centerMm || kg !== undefined)
          throw Error('Fitted inertia requires the body mass and center without overrides')
        return true
      }
      const body = bodies?.[object]
      return !centerMm && body?.type === 'dynamic' && body.compound
    })
    .map((l) => l.object)
  const fitted = fitNames.length && scene ? inspectMass(evaluate(scene), fitNames) : undefined
  const masses = loads.map(({ object, kg, centerMm, inertiaKgMm2 }) => {
    const body = bodies?.[object]
    const mass = kg ?? (body?.type === 'dynamic' ? body.mass : undefined)
    if (mass === undefined) throw Error('Specify kg for non-dynamic load ' + object)
    const tensor = inertiaKgMm2 === 'fitted' ? fitted![object].inertiaKgMm2 : inertiaKgMm2
    return {
      object,
      kg: mass,
      centerMm: centerMm ?? fitted?.[object]?.centerLocalMm,
      ...(tensor && { inertiaKgMm2: tensor }),
    }
  })
  const totalKg = masses.reduce((sum, l) => sum + l.kg, 0)
  if (!Number.isFinite(totalKg)) throw Error('Invalid total mass')
  const sharing = args.loadSharing || !!args.normalLimitsN
  for (const name of Object.keys(args.normalLimitsN ?? {}))
    if (!objects.includes(name)) throw Error('Unknown limited support: ' + name)
  if (sharing && !args.inertial && !args.equilibrium)
    throw Error('Load sharing requires inertial or equilibrium forces')
  if (args.inertial && args.equilibrium) throw Error('Choose inertial or equilibrium')
  const equilibrium = args.equilibrium && equilibriumForces(totalKg, args.equilibrium)
  const { frames, axis, samples } =
    'frames' in source
      ? source
      : auditFrames(
          source,
          args,
          masses.filter((m) => m.inertiaKgMm2).map((m) => m.object),
        )
  const dt = scene?.physics?.dt
  if (args.inertial && samples.length < 3) throw Error('Inertial audit requires at least three samples')
  const times = args.inertial ? motionTimes(axis, samples, dt) : samples
  const checking = args.inertial?.checkFriction
  if (checking && args.inertial?.staticFriction === undefined)
    throw Error('Checking friction requires staticFriction')
  if (checking && samples.length > 66) throw Error('Support proof exceeds 64 interior samples')
  const observations: MotionObservation[] = []
  const recorded: SupportFrame[] = []
  const unchecked: number[] = []
  const polygonLimit = args.review ? 256 : 4096
  const module = 'frames' in source ? source.module : undefined
  const reactionAt = args.inertial
    ? inertialReactionBatch(masses, args.planeZ, args.inertial, module)
    : undefined
  const footprint =
    !sharing && 'frames' in source ? playbackFootprint(args, polygonLimit, module) : undefined
  const bounds = boundsReader()
  const timeline = []
  const polygons: number[][][] = []
  let remaining = 15_000_000
  let index = 0
  const scales = new Map<string, Vector3>()
  type Pose = LoadPose & { frame: Pick<Frame, 'model'>; sample: number; center: Vector3 }
  let previous: LoadPose | undefined, pending: Pose | undefined
  for await (const incoming of frames) {
    const time = samples[index]
    const { model } = incoming
    function instance(name: string) {
      if (!Object.hasOwn(model.objects, name))
        throw Error('Unknown or hidden object ' + name + ' at ' + axis + ' ' + time)
      return model.objects[name]
    }
    for (const name of objects) remaining -= model.meshes[instance(name).mesh].indices.length / 3
    if (remaining < 0) throw Error('Support audit exceeds 15 million sampled triangles')
    observer?.pose?.(model, times[index])
    const mean = new Vector3(),
      points: Vector3[] = []
    const orientations: LoadPose['orientations'] = []
    for (const { object, kg, centerMm, inertiaKgMm2 } of masses) {
      const { mesh, matrix } = instance(object)
      const transform = new Matrix4().fromArray(matrix)
      orientations.push(inertiaKgMm2 ? rigidOrientation(transform, scales, object) : undefined)
      let point: Vector3
      if (centerMm) {
        point = new Vector3(...centerMm)
          .applyMatrix4(new Matrix4().extractRotation(transform))
          .add(new Vector3().setFromMatrixPosition(transform))
      } else {
        point = bounds(model.meshes[mesh]).getCenter(new Vector3()).applyMatrix4(transform)
      }
      mean.addScaledVector(point, kg / totalKg)
      points.push(point)
    }
    if (checking)
      recorded.push({
        sample: time,
        points: points.map((p) => p.toArray()),
        orientations: orientations.map((q) => q?.toArray() ?? null),
      })
    const pose: Pose = {
      frame: incoming,
      sample: time,
      seconds: times[index++],
      points,
      orientations,
      center: mean,
    }
    const current: Pose = pending ?? pose
    let dynamic: ReturnType<NonNullable<typeof reactionAt>> | undefined
    if (reactionAt) {
      if (previous && pending) dynamic = reactionAt(previous, pending, pose)
      previous = pending && {
        seconds: pending.seconds,
        points: pending.points,
        orientations: pending.orientations,
      }
      pending = pose
      if (!dynamic) continue
    }
    const { frame, sample, center } = current
    if (!center.toArray().every(Number.isFinite)) throw Error('Invalid load center')
    const loadXY: [number, number] | null = dynamic ? dynamic.loadXY : [center.x, center.y]
    if (equilibrium && loadXY) {
      const [x, y, z] = equilibrium.effectiveGravityMmS2
      const height = center.z - args.planeZ
      loadXY[0] += height * (x / -z)
      loadXY[1] += height * (y / -z)
      if (!loadXY.every(Number.isFinite)) throw Error('Invalid equilibrium projection')
    }
    const forces = dynamic?.reaction ?? equilibrium
    const couple =
      sharing &&
      dynamic?.reaction.staticFriction !== undefined &&
      (!!dynamic.reaction.yawMomentNmm || !!checking) &&
      !dynamic.reaction.sliding
    const {
      parts,
      areaMm2,
      marginMm,
      polygonXY,
      limitingEdgeXY,
      reactions,
      unresolved,
      capacityCode,
      patches,
    } = footprint
      ? footprint(frame, loadXY ?? undefined)
      : measureSupport(
          frame,
          {
            ...args,
            loadXY: loadXY ?? undefined,
          },
          polygonLimit,
          module,
          sharing ? forces?.normalN : undefined,
          args.normalLimitsN,
          couple,
        )
    if (observer?.footprint && loadXY && areaMm2 > 0) {
      if (!polygonXY || polygonXY.length > 256)
        throw Error('Motion correction requires at most 256 hull vertices per sample')
      observer.footprint({
        polygon: polygonXY,
        load: loadXY,
        accelerationFactor: dynamic
          ? (totalKg * (center.z - args.planeZ)) / (1000 * dynamic.reaction.normalN)
          : 0,
      })
    }
    const edgeMomentNmm = forces && marginMm !== null ? marginMm * forces.normalN : null
    if (edgeMomentNmm !== null && !Number.isFinite(edgeMomentNmm)) throw Error('Invalid edge moment')
    if (args.review) {
      if (!polygonXY) throw Error('Review requires at most 256 hull vertices per sample')
      polygons.push(polygonXY)
    }
    const floating = parts.filter((p) => p.state === 'floating').map((p) => p.name)
    const embedded = parts.filter((p) => p.state === 'embedded').map((p) => p.name)
    const contacts = objects.length - floating.length - embedded.length
    const failures = []
    if (embedded.length) failures.push('penetration')
    if (contacts < minContacts) failures.push('contacts')
    if (loadXY === null) failures.push('noCompression')
    if (areaMm2 <= 0) failures.push('noArea')
    else if (marginMm === null && loadXY !== null) throw Error('Invalid support margin')
    else if (marginMm !== null && marginMm + 1e-9 < minMargin) failures.push('margin')
    if (forces?.sliding) failures.push('sliding')
    const reaction = dynamic?.reaction
    let friction: ReturnType<typeof checkFootprintFriction> | undefined
    const tippingEdge = marginMm !== null && marginMm < -1e-9 && areaMm2 > 0 ? limitingEdgeXY : undefined
    const spinTorqueNmm = reaction?.spinTorqueNmm ?? ([0, 0, 0] as [number, number, number])
    if (
      checking &&
      reaction &&
      reaction.staticFriction !== undefined &&
      reaction.yawMomentNmm === null
    ) {
      const { normalN, shearXYN, staticFriction, momentAtReferenceNmm } = reaction
      observations.push({
        sample,
        normalN,
        shearXYN,
        staticFriction,
        spinTorqueNmm,
        momentAtReferenceNmm,
        evidence: { status: 'noCompression' },
      })
    } else if (
      reaction &&
      reaction.staticFriction !== undefined &&
      reaction.yawMomentNmm !== null &&
      loadXY &&
      marginMm !== null &&
      (marginMm >= 0 || (checking && tippingEdge))
    ) {
      const { normalN, shearXYN, yawMomentNmm, staticFriction } = reaction
      if (marginMm >= 0 && !reaction.sliding && yawMomentNmm !== 0) {
        friction = polygonXY
          ? checkFootprintFriction(
              polygonXY,
              loadXY,
              normalN,
              shearXYN,
              yawMomentNmm,
              staticFriction,
              module,
              capacityCode === 1 ? patches : undefined,
            )
          : { status: 'unresolved' }
        if (friction.status === 'feasible' && reactions && patches && capacityCode === 1) {
          // Report the same allocation that produced the traction witness.
          for (const row of reactions) {
            let sum = 0,
              x = 0,
              y = 0
            for (const c of friction.contacts)
              if (c.object === row.object) {
                const f = c.forceN[2]
                sum += f
                x += f * c.pointXY[0]
                y += f * c.pointXY[1]
              }
            row.exampleN = sum
            row.centerXY = sum > 0 ? [x / sum, y / sum] : null
          }
        }
        if (friction.status === 'infeasible')
          failures.push(args.normalLimitsN && capacityCode === 1 ? 'limitedFriction' : 'twist')
        if (friction.status === 'unresolved') failures.push('frictionUnresolved')
      }
      if (checking) {
        if (!polygonXY || polygonXY.length > 256)
          throw Error('Support proof exceeds 256 vertices per sample')
        const common = {
          sample,
          spinTorqueNmm,
          polygonXY,
          loadXY,
          normalN,
          shearXYN,
          yawMomentNmm,
          staticFriction,
        }
        const groups = patches && capacityCode === 1 ? patches : undefined
        const evidence = tippingEdge
          ? { status: 'tipping' as const, edgeXY: tippingEdge }
          : reaction.sliding
            ? { status: 'infeasible' as const }
            : (friction ?? proportionalContacts(polygonXY, loadXY, normalN, shearXYN, groups, module))
        const limits = groups?.map(({ object, points }) => ({
          object,
          points,
          limitN: args.normalLimitsN?.[object] ?? normalN,
        }))
        if (
          evidence.status === 'unresolved' ||
          (args.normalLimitsN && !limits && evidence.status === 'feasible')
        )
          unchecked.push(sample)
        else if (evidence.status === 'feasible') {
          const { status, contacts, radiusMm } = evidence
          if (limits) {
            const patches = limits.map((p) => ({
              ...p,
              contacts: contacts
                .filter((c) => c.object === p.object)
                .map(({ pointXY, forceN }) => ({ pointXY, forceN })),
            }))
            observations.push({ ...common, evidence: { status, radiusMm, patches } })
          } else observations.push({ ...common, evidence: { status, contacts, radiusMm } })
        } else if ('separator' in evidence && limits) {
          const { status, radiusMm, separator, gap, threshold, bounds } = evidence
          if (threshold === undefined || !bounds) throw Error('Missing friction bounds')
          const patches = limits.map((p, i) => ({ ...p, lower: bounds[i] }))
          observations.push({
            ...common,
            evidence: { status, radiusMm, separator, gap, threshold, patches },
          })
        } else observations.push({ ...common, evidence })
      }
    } else if (checking) unchecked.push(sample)
    const normalLoads = embedded.length ? undefined : reactions
    const capacityStatus = !normalLoads
      ? unresolved
        ? 'unresolved'
        : 'unsupported'
      : capacityCode === -1
        ? 'overload'
        : capacityCode !== 1
          ? 'unresolved'
          : normalLoads.some((r) => r.overload === 'possible')
            ? 'conditional'
            : 'within'
    if (args.normalLimitsN) {
      if (capacityStatus === 'overload') failures.push('overload')
      else if (capacityStatus === 'unresolved' || capacityStatus === 'unsupported')
        failures.push('capacityUnverified')
    }
    timeline.push({
      ...(args.normalLimitsN && { capacityStatus }),
      ...(sharing && {
        normalLoads: normalLoads ?? null,
        normalLoadStatus: normalLoads ? 'feasible' : unresolved ? 'unresolved' : 'unsupported',
      }),
      ...(friction && {
        friction,
        ...(patches && capacityCode === 1 && { jointFriction: friction.status }),
      }),
      limitingEdgeXY,
      ...(forces && { loadXY, edgeMomentNmm }),
      ...(dynamic && { reaction: dynamic.reaction }),
      sample,
      centerMm: center.toArray(),
      contacts,
      areaMm2,
      marginMm,
      floating,
      embedded,
      failures,
    })
  }
  const frictionProof = checking
    ? await exportSupportProof(
        observations,
        {
          planeZ: args.planeZ,
          gravityMmS2: args.inertial!.gravityMmS2,
          dt,
          loads: masses.map(({ object, kg, inertiaKgMm2 }) => ({ object, kg, inertiaKgMm2 })),
          frames: recorded,
        },
        axis,
        unchecked,
        checking,
      )
    : undefined
  const failed = timeline.filter((s) => s.failures.length)
  const worst = timeline.filter((s) => s.marginMm !== null).sort((a, b) => a.marginMm! - b.marginMm!)[0]
  return {
    axis,
    planeZ: args.planeZ,
    tolerance: args.tolerance,
    masses,
    totalKg,
    ...(equilibrium && { equilibrium }),
    ...(args.inertial && { inertial: args.inertial, inputSampleCount: samples.length }),
    minContacts,
    minMargin,
    ...(frictionProof && { frictionProof }),
    passed:
      !failed.length && (!frictionProof || (frictionProof.status === 'verified' && !unchecked.length)),
    failures: failed.length,
    firstFailure: failed[0]?.sample ?? null,
    lowestMarginSample: worst?.sample ?? null,
    sampleCount: timeline.length,
    review: args.review
      ? await supportReview(axis, minMargin, timeline, polygons, frictionProof)
      : undefined,
    timeline: args.summaryOnly ? timeline.filter((row) => row === failed[0] || row === worst) : timeline,
  }
}
