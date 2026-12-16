import { z } from 'zod'
import { captureVertices, vertexDrift } from './mesh-packet.js'
import { id } from './id.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { auditSupport, supportAuditShape, type SupportSample } from './support-audit.js'
import type { Scene } from './types.js'

const shape = z
  .strictObject(supportAuditShape)
  .omit({ review: true, summaryOnly: true, replay: true })
  .extend({
    root: id.describe('Top-level part with a position track. Its descendants carry the loads.'),
    maxShiftMm: z.number().positive(),
    times: supportAuditShape.times.unwrap().min(2),
  })
export const balanceMotionShape = shape.shape

export function solveMotion(samples: SupportSample[], margin: number, module?: WebAssembly.Module) {
  const batch = fixedBatch(
    'support_motion_v1',
    3 + samples.reduce((n, s) => n + 3 + 2 * s.polygon.length, 0),
    module,
  )
  const p = batch.packet
  p[0] = margin
  let i = 3
  for (const { polygon, load } of samples) {
    p[i++] = polygon.length
    p.set(load, i)
    i += 2
    for (const point of polygon) {
      p.set(point, i)
      i += 2
    }
  }
  const code = batch.run()
  if (code === -2) return null
  if (code) throw Error('Invalid support motion packet')
  return [batch.packet[1], batch.packet[2]] as [number, number]
}

export async function balanceMotion(scene: Scene, args: z.output<typeof shape>) {
  const { root, maxShiftMm } = args
  const animation = structuredClone(scene.animation)
  const track = animation?.tracks.find((t) => t.target === 'parts.' + root + '.position')
  if (!animation || !track || !scene.parts?.[root] || scene.parts[root].parent)
    throw Error('Expected an animated top-level part with a position track')
  if (args.inertial?.checkFriction)
    throw Error('Use audit_support on the candidate for a friction proof')
  const options = { ...args, summaryOnly: true, review: false }
  const samples: SupportSample[] = []
  const references: Float64Array[] = []
  let remaining = 6_000_000
  const before = await auditSupport(scene, options, {
    footprint: (s) => samples.push(s),
    pose: (model) => {
      const snapshot = captureVertices(model, args.objects)
      remaining -= snapshot.length
      if (remaining < 0) throw Error('Motion correction exceeds 6 million support coordinates')
      references.push(snapshot)
    },
  })
  if (before.passed) return { status: 'balanced' as const, before }
  if (samples.length !== before.sampleCount) return { status: 'missingSupport' as const, before }
  const shiftXY = solveMotion(samples, args.minMargin)
  if (!shiftXY) return { status: 'infeasible' as const, before }
  const distance = Math.hypot(...shiftXY)
  if (distance > maxShiftMm) return { status: 'limit' as const, before, shiftXY }
  if (!distance) return { status: 'unchanged' as const, before }
  for (const key of track.keys) {
    if (!Array.isArray(key.value)) throw Error('Expected vector position keys')
    key.value = [key.value[0] + shiftXY[0], key.value[1] + shiftXY[1], key.value[2]]
  }
  let index = 0
  let driftMm = 0
  const after = await auditSupport({ ...scene, animation }, options, {
    pose: (model) => {
      driftMm = Math.max(driftMm, vertexDrift(model, args.objects, references[index++]))
    },
  })
  if (driftMm > 1e-6) return { status: 'movedSupport' as const, before, after, shiftXY, driftMm }
  if (!after.passed) return { status: 'rejected' as const, before, after, shiftXY }
  return { status: 'corrected' as const, before, after, shiftXY, driftMm, changes: { animation } }
}
