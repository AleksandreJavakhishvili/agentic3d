import { inspectMass } from './physics.js'
import { evaluate } from './scene.js'
import { supportReview } from './support-review.js'
import { boundsReader } from './world-geometry.js'
import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { auditFrames, sampleShape } from './audit-frames.js'
import { expandedPhysics } from './game/prefabs.js'
import { id } from './id.js'
import { footprintShape, measureSupport } from './support.js'
import type { Scene } from './types.js'

const load = z.strictObject({
  object: id,
  kg: z.number().positive().optional().describe('Defaults to the dynamic body mass in kg'),
  centerMm: z
    .tuple([z.number(), z.number(), z.number()])
    .optional()
    .describe(
      'Local offset from object origin in mm, rotated without scaling. Defaults to the compound center of mass or the object bounds center.',
    ),
})
export const supportAuditShape = {
  ...footprintShape,
  ...sampleShape,
  loads: z.array(load).min(1).max(64),
  equilibrium: z
    .strictObject({
      effectiveGravityMmS2: z
        .tuple([z.number(), z.number(), z.number().negative()])
        .describe('World gravity minus imposed translational acceleration in mm/s². Z must point down.'),
      staticFriction: z
        .number()
        .nonnegative()
        .optional()
        .describe(
          'Shared coefficient at the support plane. Omit to report required friction without testing slip.',
        ),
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
  const requiredFriction = Math.hypot(x, y) / -z
  const shearN = normalN * requiredFriction
  if (!(normalN > 0) || ![normalN, requiredFriction, shearN].every(Number.isFinite))
    throw Error('Invalid equilibrium force')
  return {
    effectiveGravityMmS2,
    normalN,
    shearN,
    requiredFriction,
    staticFriction,
    sliding: staticFriction === undefined ? null : requiredFriction > staticFriction,
  }
}

export async function auditSupport(scene: Scene, args: Options) {
  const { objects, loads, minMargin, minContacts = objects.length } = args
  if (new Set(objects).size !== objects.length) throw Error('Select distinct support objects')
  if (minContacts > objects.length) throw Error('minContacts exceeds support count')
  if (new Set(loads.map((l) => l.object)).size !== loads.length) throw Error('Duplicate load object')
  const bodies = expandedPhysics(scene)?.bodies
  const compounds = loads
    .filter(({ object, centerMm }) => {
      const body = bodies?.[object]
      return !centerMm && body?.type === 'dynamic' && body.compound
    })
    .map((l) => l.object)
  const fitted = compounds.length ? inspectMass(evaluate(scene), compounds) : undefined
  const masses = loads.map(({ object, kg, centerMm }) => {
    const body = bodies?.[object]
    const mass = kg ?? (body?.type === 'dynamic' ? body.mass : undefined)
    if (mass === undefined) throw Error('Specify kg for non-dynamic load ' + object)
    return { object, kg: mass, centerMm: centerMm ?? fitted?.[object]?.centerLocalMm }
  })
  const totalKg = masses.reduce((sum, l) => sum + l.kg, 0)
  if (!Number.isFinite(totalKg)) throw Error('Invalid total mass')
  const equilibrium = args.equilibrium && equilibriumForces(totalKg, args.equilibrium)
  const { frames, axis, samples } = auditFrames(scene, args)
  const bounds = boundsReader()
  const timeline = []
  const polygons: number[][][] = []
  let remaining = 15_000_000
  for await (const frame of frames) {
    const sample: number = samples[timeline.length]
    const { model } = frame
    function instance(name: string) {
      if (!Object.hasOwn(model.objects, name))
        throw Error('Unknown or hidden object ' + name + ' at ' + axis + ' ' + sample)
      return model.objects[name]
    }
    for (const name of objects) remaining -= model.meshes[instance(name).mesh].indices.length / 3
    if (remaining < 0) throw Error('Support audit exceeds 15 million sampled triangles')
    const center = new Vector3()
    for (const { object, kg, centerMm } of masses) {
      const { mesh, matrix } = instance(object)
      const transform = new Matrix4().fromArray(matrix)
      let point: Vector3
      if (centerMm) {
        point = new Vector3(...centerMm)
          .applyMatrix4(new Matrix4().extractRotation(transform))
          .add(new Vector3().setFromMatrixPosition(transform))
      } else {
        point = bounds(model.meshes[mesh]).getCenter(new Vector3()).applyMatrix4(transform)
      }
      center.addScaledVector(point, kg / totalKg)
    }
    if (!center.toArray().every(Number.isFinite)) throw Error('Invalid load center')
    const loadXY: [number, number] = [center.x, center.y]
    if (equilibrium) {
      const [x, y, z] = equilibrium.effectiveGravityMmS2
      const height = center.z - args.planeZ
      loadXY[0] += height * (x / -z)
      loadXY[1] += height * (y / -z)
      if (!loadXY.every(Number.isFinite)) throw Error('Invalid equilibrium projection')
    }
    const { parts, areaMm2, marginMm, polygonXY } = measureSupport(frame, { ...args, loadXY })
    const edgeMomentNmm = equilibrium && marginMm !== null ? marginMm * equilibrium.normalN : null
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
    if (marginMm === null) failures.push('noArea')
    else if (marginMm + 1e-9 < minMargin) failures.push('margin')
    if (equilibrium?.sliding) failures.push('sliding')
    timeline.push({
      ...(equilibrium && { loadXY, edgeMomentNmm }),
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
  const failed = timeline.filter((s) => s.failures.length)
  const worst = timeline.filter((s) => s.marginMm !== null).sort((a, b) => a.marginMm! - b.marginMm!)[0]
  return {
    axis,
    planeZ: args.planeZ,
    tolerance: args.tolerance,
    masses,
    totalKg,
    ...(equilibrium && { equilibrium }),
    minContacts,
    minMargin,
    passed: !failed.length,
    failures: failed.length,
    firstFailure: failed[0]?.sample ?? null,
    lowestMarginSample: worst?.sample ?? null,
    sampleCount: timeline.length,
    review: args.review ? await supportReview(axis, minMargin, timeline, polygons) : undefined,
    timeline: args.summaryOnly ? timeline.filter((row) => row === failed[0] || row === worst) : timeline,
  }
}
