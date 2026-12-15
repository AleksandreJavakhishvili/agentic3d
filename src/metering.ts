import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { basis } from './optics.js'
import { measureForeground } from './metrics.js'
import type { Frame } from './types.js'
import { encodeImage, traceRadiance, type Radiance, type TraceOptions } from './tracer.js'

const fraction = z.number().min(0).max(1)
const regionSchema = z
  .strictObject({ x: fraction, y: fraction, width: fraction.positive(), height: fraction.positive() })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1, 'Region must fit inside the image')

export const meterShape = {
  region: regionSchema.optional().describe('Meter normalized image coordinates from the top left'),
  objects: z
    .array(z.string().min(1))
    .min(1)
    .max(4096)
    .optional()
    .describe('Meter visible surfaces of these evaluated object IDs'),
  targetLuma: z.number().min(0).max(255).default(145).describe('Desired foreground mean luma'),
  minContrast: z
    .number()
    .min(0)
    .max(127.5)
    .default(45)
    .describe('Minimum foreground luma standard deviation'),
  maxClipping: z
    .number()
    .min(0)
    .max(1)
    .default(0.02)
    .describe('Allowed fraction of clipped foreground pixels'),
}
export const meterSchema = z.strictObject(meterShape)
type Meter = z.output<typeof meterSchema>

// Orthographic pixel centers. Only selected-object metering needs depth.
export function silhouette(
  { scene: { camera }, model }: Frame,
  width: number,
  height: number,
  { region, objects }: Pick<Meter, 'region' | 'objects'>,
) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 4096 * 4096
  )
    throw RangeError('Expected positive metering dimensions up to 16,777,216 pixels')
  const { right, up, forward } = basis(camera.eye, camera.target)
  const view = new Matrix4()
    .makeBasis(right, up, forward.negate())
    .setPosition(...camera.eye)
    .invert()
  const selected = objects && new Set(objects)
  if (selected)
    for (const key of selected)
      if (!Object.hasOwn(model.objects, key)) throw Error('Unknown metering object ' + key)
  const depth = selected && new Float64Array(width * height).fill(-Infinity)
  const scale = height / camera.span
  const mask = new Uint8Array(width * height)
  // Half-open crop in pixel-center coordinates.
  const x0 = region ? Math.ceil(region.x * width - 0.5) : 0
  const y0 = region ? Math.ceil(region.y * height - 0.5) : 0
  const x1 = region ? Math.ceil((region.x + region.width) * width - 0.5) : width
  const y1 = region ? Math.ceil((region.y + region.height) * height - 0.5) : height
  for (const [key, instance] of Object.entries(model.objects)) {
    const include = selected && !selected.has(key) ? 0 : 1
    const transform = new Matrix4().multiplyMatrices(view, new Matrix4().fromArray(instance.matrix))
    const { positions, indices } = model.meshes[instance.mesh]
    const points: Vector3[] = []
    for (let i = 0; i < positions.length; i += 3) {
      const p = new Vector3().fromArray(positions, i).applyMatrix4(transform)
      points.push(p.set(width / 2 + p.x * scale, height / 2 - p.y * scale, p.z))
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]],
        b = points[indices[i + 1]],
        c = points[indices[i + 2]]
      if (Math.min(a.z, b.z, c.z) > -0.001) continue
      const ax = b.x - a.x,
        ay = b.y - a.y,
        bx = c.x - a.x,
        by = c.y - a.y
      const det = ax * by - ay * bx
      if (!det) continue
      const left = Math.max(x0, Math.ceil(Math.min(a.x, b.x, c.x) - 0.5))
      const right = Math.min(x1 - 1, Math.floor(Math.max(a.x, b.x, c.x) - 0.5))
      const top = Math.max(y0, Math.ceil(Math.min(a.y, b.y, c.y) - 0.5))
      const bottom = Math.min(y1 - 1, Math.floor(Math.max(a.y, b.y, c.y) - 0.5))
      for (let y = top; y <= bottom; y++)
        for (let x = left; x <= right; x++) {
          const dx = x + 0.5 - a.x,
            dy = y + 0.5 - a.y
          const u = (dx * by - dy * bx) / det,
            v = (dy * ax - dx * ay) / det
          if (u < 0 || v < 0 || u + v > 1) continue
          const z = a.z + u * (b.z - a.z) + v * (c.z - a.z)
          const index = y * width + x
          if (z > -0.001 || (depth && z <= depth[index])) continue
          if (depth) depth[index] = z
          mask[index] = include
        }
    }
  }
  if (!mask.includes(1))
    throw Error('No foreground pixels. Check camera framing or increase resolution.')
  return mask
}

export function scoreLight(
  mask: Uint8Array,
  rgba: Buffer,
  { targetLuma, minContrast, maxClipping }: Meter,
  fill = false,
) {
  const metrics = measureForeground(mask, rgba, fill ? targetLuma * 0.4 : undefined)
  const loss =
    Math.abs(metrics.meanLuma - targetLuma) / 255 +
    Math.max(0, minContrast - metrics.contrast) / 127.5 +
    2 * Math.max(0, metrics.clipping - maxClipping) +
    (metrics.shadowDeficit ?? 0)
  return { metrics, score: 100 / (1 + loss) }
}

// Reuse a bounded set of radiance samples, then verify on the full mask.
export function exposureChoice(
  mask: Uint8Array,
  radiance: Radiance,
  initial: number,
  settings: Meter,
  shadows = false,
) {
  const count = mask.reduce((a, v) => a + v, 0)
  const indices = new Uint32Array(Math.min(count, 8192))
  let seen = 0,
    next = 0
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    if (seen === Math.floor(((next + 0.5) * count) / indices.length)) indices[next++] = i
    seen++
  }
  const subset = new Uint8Array(indices.length).fill(1)
  const score = (ev: number) =>
    scoreLight(subset, radiance.develop(ev, indices).data, settings, shadows).score
  let best = initial,
    high = score(initial)
  function consider(ev: number) {
    if (ev < -8 || ev > 8 || ev === best) return
    const value = score(ev)
    if (value > high) {
      best = ev
      high = value
    }
  }
  for (let i = -8; i <= 8; i++) consider(i)
  for (const step of [0.5, 0.25, 0.125, 0.0625]) {
    const center = best
    consider(center - step)
    consider(center + step)
  }
  return best
}

// No gallery writes. Always validate the sampled decision at final resolution.
export async function traceMetered(
  frame: Frame,
  options: TraceOptions,
  meter: z.input<typeof meterSchema> = {},
) {
  const start = performance.now()
  const settings = meterSchema.parse(meter)
  const mask = silhouette(frame, options.width, options.height, settings)
  const radiance = await traceRadiance(frame, options)
  const initial = frame.scene.exposure
  const candidate = exposureChoice(mask, radiance, initial, settings)
  function trial(exposure: number) {
    const image = radiance.develop(exposure)
    return { image, exposure, ...scoreLight(mask, image.data, settings) }
  }
  const baseline = trial(initial)
  const proposed = candidate === initial ? baseline : trial(candidate)
  const best = proposed.score > baseline.score ? proposed : baseline
  return {
    ...encodeImage(radiance, best.exposure, start, best.image).result,
    exposure: best.exposure,
    metrics: best.metrics,
    baseline: baseline.metrics,
  }
}
