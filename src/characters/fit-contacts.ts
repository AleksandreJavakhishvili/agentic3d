import { z } from 'zod'
import { id } from '../id.js'
import { sampleTimes } from '../clip.js'
import { bakeSchema, bakeSettings } from '../glb-motion.js'
import { glb } from '../glb.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { evaluate, patch } from '../scene.js'
import { auditGlbTrajectory, trajectoryShape } from '../trajectory.js'
import type { Frame } from '../types.js'
import { auditSkin } from './audit.js'
import type { P } from './sculpt.js'

const group = z.strictObject({
  object: id,
  followers: z.array(id).max(32).default([]).describe('Other rigs sharing this tip and bind axes.'),
  anchors: z
    .array(
      z.strictObject({
        vertex: z.number().int().nonnegative(),
        anchorMm: z.tuple([z.number(), z.number(), z.number()]),
      }),
    )
    .min(3)
    .max(256)
    .describe('Noncollinear bind vertices and desired fixed world points in Z-up mm.'),
})
export const fitContactsShape = {
  groups: z.array(group).min(1).max(32),
  motion: bakeSchema,
  hz: trajectoryShape.hz,
  toleranceMm: trajectoryShape.toleranceMm,
  contactToleranceMm: z.number().positive().default(0.05),
}
const schema = z.strictObject(fitContactsShape)

function solve(frame: Frame, { object, anchors }: z.output<typeof group>, module?: WebAssembly.Module) {
  const part = frame.scene.parts![object]
  const rig = frame.scene.rigs![object]
  const points = frame.model.meshes['asset-' + part.asset].positions
  const task = fixedBatch('contact_fit_v1', 6 + anchors.length * 6, module)
  task.packet.set([...part.dimensions, ...rig.tip])
  for (const [i, { vertex, anchorMm }] of anchors.entries()) {
    if (vertex >= points.length / 3) throw Error('Invalid contact vertex: ' + object)
    task.packet.set(points.slice(3 * vertex, 3 * vertex + 3), 6 + 6 * i)
    task.packet.set(anchorMm, 9 + 6 * i)
  }
  const code = task.run()
  if (code === -2) throw Error('Choose noncollinear contact vertices and anchors: ' + object)
  if (code) throw Error('Invalid contact fit: ' + object)
  const [x, y, z, rx, ry, rz, errorMm] = task.packet
  return { object, errorMm, target: [x, y, z] as P, tipRotation: [rx, ry, rz] as P }
}

// Whole-clip stance only. Never silently replace animated end controls.
export async function fitContacts(
  frame: Frame,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const { groups, motion, hz, toleranceMm, contactToleranceMm } = schema.parse(input)
  const { scene } = frame
  const { duration } = bakeSettings(scene, motion)
  if (duration * hz > 599) throw Error('Choose at most 600 skin samples')
  const objects = groups.flatMap((g) => [g.object, ...g.followers])
  if (objects.length > 128 || new Set(objects).size !== objects.length)
    throw Error('Choose up to 128 distinct contact rigs')
  for (const name of objects) {
    if (!Object.hasOwn(scene.rigs ?? {}, name)) throw Error('Missing contact rig: ' + name)
    if (
      scene.animation?.tracks.some(
        (t) => t.target === 'rigs.' + name + '.target' || t.target === 'rigs.' + name + '.tipRotation',
      )
    )
      throw Error('Cannot replace animated end control: ' + name)
  }
  const pins = groups.flatMap(({ object, anchors }) =>
    anchors.map((a) => ({ ...a, object, start: 0, end: duration, toleranceMm: contactToleranceMm })),
  )
  if (pins.length > 256) throw Error('Select up to 256 contact anchors')
  const fits = groups.map((g) => solve(frame, g, module))
  if (fits.some((f) => f.errorMm > contactToleranceMm))
    return { status: 'inconsistent' as const, fits, changes: null }
  const rigs = Object.fromEntries(
    groups.flatMap(({ object, followers }, i) =>
      [object, ...followers].map(
        (name) =>
          [
            name,
            { targetSpace: 'world' as const, target: fits[i].target, tipRotation: fits[i].tipRotation },
          ] as const,
      ),
    ),
  )
  const changes = { rigs }
  const check = async (f: Frame) => {
    const bytes = await glb(f, { motion, shot: false })
    const report = await auditGlbTrajectory(
      f,
      bytes,
      { objects, hz, toleranceMm, pins, duration },
      module,
    )
    const worst = (kind: 'source' | 'delivered') => {
      const point = report.contacts.reduce((a, b) => (a[kind].driftMm >= b[kind].driftMm ? a : b))
      return { object: point.object, vertex: point.vertex, ...point[kind] }
    }
    return {
      passed: report.passed,
      sha256: report.sha256,
      samples: report.sampleCount,
      source: worst('source'),
      delivered: worst('delivered'),
      geometry: report.results,
    }
  }
  const before = await check(frame)
  if (before.passed) return { status: 'stable' as const, before, fits, changes: null }
  const candidate = evaluate(patch(scene, changes))
  const after = await check(candidate)
  if (!after.passed) return { status: 'failed' as const, before, after, fits, changes: null }
  const times = sampleTimes(duration, hz)
  for (const name of objects) {
    const audit = await auditSkin(candidate, { name, times, selfContact: true })
    const result = audit.results[0]
    if (result.nonpositive || result.selfContact?.failedSamples)
      return { status: 'deformation' as const, name, result, before, after, fits, changes: null }
  }
  return { status: 'corrected' as const, before, after, fits, changes }
}
