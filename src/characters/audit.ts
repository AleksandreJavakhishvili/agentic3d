import { motionFrames } from '../motion.js'
import { poseSampler } from '../animated-pose.js'
import { z } from 'zod'
import { rigSampler } from '../animation.js'
import { id, rigSchema } from '../schema.js'
import type { Frame } from '../types.js'
import { selfContactSampler } from '../self-contact.js'
import { skinAuditSampler, skinView } from './skin.js'

export const skinAuditShape = {
  name: id,
  times: z.array(z.number().min(0).max(3600)).min(1).max(600),
  selfContact: z
    .boolean()
    .optional()
    .describe(
      'Check deformed triangles without shared vertex indices. Exclude contacting or collapsed poses from blend recommendations.',
    ),
  blends: z.array(rigSchema.shape.blend).max(16).optional(),
}
const options = z.strictObject(skinAuditShape)
export async function auditSkin(
  frame: Frame,
  { name, times, blends, selfContact }: z.output<typeof options>,
  module?: WebAssembly.Module,
) {
  const { scene, model } = frame
  const rig = scene.rigs?.[name]
  if (!rig) throw Error('Missing rig ' + name)
  const part = scene.parts![name]
  const mesh = model.meshes['asset-' + part.asset]
  const { positions } = mesh
  const vertices = positions.length / 3
  const widths = [...new Set([rig.blend, ...(blends ?? [])])]
  if (vertices * times.length * widths.length > 50_000_000)
    throw Error('Reduce skin audit times or blend widths to stay within 50 million vertex samples')
  if (selfContact && (mesh.indices.length / 3) * times.length * widths.length > 10_000_000)
    throw Error('Reduce skin audit times or blend widths to stay within 10 million triangle samples')
  const check = selfContact ? selfContactSampler(mesh, module) : undefined
  const deform = selfContact ? skinView(positions, part.dimensions, module) : undefined
  const measure = skinAuditSampler(positions, part.dimensions, module)
  const sample = rigSampler(scene)
  const world = rig.targetSpace === 'world' ? poseSampler(scene, new Set())(name) : undefined
  // Replay once in chronological order even if the caller requests random seeks.
  const simulated = new Map<number, number[]>()
  if (world && scene.physics) {
    const ordered = [...new Set(times)].sort((a, b) => a - b)
    if (ordered.at(-1)! > 60) throw Error('World targets with physics require times through 60 seconds')
    let index = 0
    for await (const f of motionFrames(scene, ordered)) {
      simulated.set(ordered[index++], f.model.objects[name].matrix)
    }
  }
  const poses = times.map((time) => ({
    time,
    pose: sample(time).rigs?.[name] ?? rig,
    matrix: simulated.get(time) ?? world?.at(time).toArray(),
  }))
  const results = widths.map((blend) => {
    let failedSamples = 0
    let firstFailure: ({ time: number } & ReturnType<ReturnType<typeof selfContactSampler>>) | undefined
    let minimum = Infinity,
      maximum = -Infinity,
      nonpositive = 0,
      vertex = 0,
      worstTime = 0
    for (const { time, pose, matrix } of poses) {
      try {
        const candidate = { ...pose, blend }
        const result = measure(candidate, matrix)
        if (check && deform) {
          const contact = check(deform(candidate, matrix))
          if (contact.pairs || contact.collapsed) {
            failedSamples++
            if (!firstFailure || time < firstFailure.time) firstFailure = { time, ...contact }
          }
        }
        if (result.minimum < minimum) {
          minimum = result.minimum
          vertex = result.vertex
          worstTime = time
        }
        maximum = Math.max(maximum, result.maximum)
        nonpositive += result.nonpositive
      } catch (error) {
        throw Error(
          'Rig ' +
            name +
            ' at ' +
            time +
            ' s: ' +
            (error instanceof Error ? error.message : String(error)),
        )
      }
    }
    return {
      blend,
      minimum,
      maximum,
      nonpositive,
      worstTime,
      vertex,
      ...(check ? { selfContact: { failedSamples, firstFailure } } : {}),
    }
  })
  const deviation = (r: (typeof results)[number]) => Math.max(1 - r.minimum, r.maximum - 1)
  const best = results
    .filter((r) => r.nonpositive === 0 && !r.selfContact?.failedSamples)
    .sort((a, b) => deviation(a) - deviation(b))[0]
  return {
    name,
    vertices,
    samples: times.length,
    results,
    changes: best && best !== results[0] ? { rigs: { [name]: { blend: best.blend } } } : null,
  }
}
