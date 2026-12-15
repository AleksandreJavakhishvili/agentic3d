import { z } from 'zod'
import { rigSampler } from '../animation.js'
import { id, rigSchema } from '../schema.js'
import type { Frame } from '../types.js'
import { skinAuditSampler } from './skin.js'

export const skinAuditShape = {
  name: id,
  times: z.array(z.number().min(0).max(3600)).min(1).max(600),
  blends: z.array(rigSchema.shape.blend).max(16).optional(),
}
const options = z.strictObject(skinAuditShape)
export function auditSkin(frame: Frame, { name, times, blends }: z.output<typeof options>) {
  const { scene, model } = frame
  const rig = scene.rigs?.[name]
  if (!rig) throw Error('Missing rig ' + name)
  const part = scene.parts![name]
  const positions = model.meshes['asset-' + part.asset].positions
  const vertices = positions.length / 3
  const widths = [...new Set([rig.blend, ...(blends ?? [])])]
  if (vertices * times.length * widths.length > 50_000_000)
    throw Error('Reduce skin audit times or blend widths to stay within 50 million vertex samples')
  const measure = skinAuditSampler(positions, part.dimensions)
  const sample = rigSampler(scene)
  const poses = times.map((time) => ({ time, pose: sample(time).rigs?.[name] ?? rig }))
  const results = widths.map((blend) => {
    let minimum = Infinity,
      maximum = -Infinity,
      nonpositive = 0,
      vertex = 0,
      worstTime = 0
    for (const { time, pose } of poses) {
      try {
        const result = measure({ ...pose, blend })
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
    return { blend, minimum, maximum, nonpositive, worstTime, vertex }
  })
  const deviation = (r: (typeof results)[number]) => Math.max(1 - r.minimum, r.maximum - 1)
  const best = results.filter((r) => r.nonpositive === 0).sort((a, b) => deviation(a) - deviation(b))[0]
  return {
    name,
    vertices,
    samples: times.length,
    results,
    changes: best && best !== results[0] ? { rigs: { [name]: { blend: best.blend } } } : null,
  }
}
