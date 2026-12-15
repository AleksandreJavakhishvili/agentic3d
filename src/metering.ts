import { fixedBatch } from './physics/rigid-runtime.js'
import { Matrix4 } from 'three'
import { z } from 'zod'
import { basis } from './optics.js'
import { measureForeground, measurePixels } from './metrics.js'
import type { Frame } from './types.js'
import { encodeImage, traceRadiance, type Radiance, type TraceOptions } from './tracer.js'

const fraction = z.number().min(0).max(1)
const regionSchema = z
  .strictObject({ x: fraction, y: fraction, width: fraction.positive(), height: fraction.positive() })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1, 'Region must fit inside the image')

export const meterShape = {
  region: regionSchema.optional().describe('Meter normalized image coordinates from the top left'),
  objects: z
    .union([z.literal('auto'), z.array(z.string().min(1)).min(1).max(4096)])
    .optional()
    .describe('Meter visible object IDs, or use auto to ignore a single dominant backdrop'),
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

type Selection = Pick<Meter, 'region' | 'objects'>
export function silhouette(frame: Frame, width: number, height: number, selection: Selection) {
  return meterMask(frame, width, height, selection).mask
}

export function meterMask(
  { scene: { camera }, model }: Frame,
  width: number,
  height: number,
  { region, objects }: Selection,
  module?: WebAssembly.Module,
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
  const selected = objects && objects !== 'auto' && new Set(objects)
  if (selected)
    for (const key of selected)
      if (!Object.hasOwn(model.objects, key)) throw Error('Unknown metering object ' + key)
  // Half-open crop in pixel-center coordinates.
  const x0 = region ? Math.ceil(region.x * width - 0.5) : 0
  const y0 = region ? Math.ceil(region.y * height - 0.5) : 0
  const x1 = region ? Math.ceil((region.x + region.width) * width - 0.5) : width
  const y1 = region ? Math.ceil((region.y + region.height) * height - 0.5) : height
  const instances = Object.entries(model.objects)
  const meshIds = new Map<string, number>()
  let size = 10 + 18 * instances.length
  for (const [, instance] of instances) {
    if (meshIds.has(instance.mesh)) continue
    meshIds.set(instance.mesh, meshIds.size)
    const { positions, indices } = model.meshes[instance.mesh]
    size += 2 + positions.length + indices.length
  }
  const batch = fixedBatch('visibility_v1', Math.max(size, 1 + Math.ceil((width * height) / 8)), module)
  const input = batch.packet
  input.set([
    width,
    height,
    height / camera.span,
    Number(objects === 'auto'),
    meshIds.size,
    instances.length,
    x0,
    y0,
    x1,
    y1,
  ])
  let offset = 10
  for (const mesh of meshIds.keys()) {
    const { positions, indices } = model.meshes[mesh]
    input.set([positions.length, indices.length], offset)
    input.set(positions, offset + 2)
    input.set(indices, offset + 2 + positions.length)
    offset += 2 + positions.length + indices.length
  }
  const matrix = new Matrix4()
  for (const [key, instance] of instances) {
    input[offset] = meshIds.get(instance.mesh)!
    input[offset + 1] = Number(!selected || selected.has(key))
    input.set(matrix.fromArray(instance.matrix).premultiply(view).elements, offset + 2)
    offset += 18
  }
  if (batch.run() !== 0) throw Error('Invalid visibility geometry or crop')
  const output = batch.packet
  const mask = new Uint8Array(output.buffer, output.byteOffset + 8, width * height).slice()
  const excludedBackdrop = output[0] ? instances[output[0] - 1][0] : null
  if (!mask.includes(1))
    throw Error('No foreground pixels. Check camera framing or increase resolution.')
  return { mask, excludedBackdrop }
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

// Verify the sampled decision using the complete mask before exporting.
function meteredImage(
  radiance: Radiance,
  initial: number,
  settings: Meter,
  mask: Uint8Array,
  baselineImage: ReturnType<Radiance['develop']>,
) {
  const candidate = exposureChoice(mask, radiance, initial, settings)
  const baseline = scoreLight(mask, baselineImage.data, settings)
  const original = {
    image: baselineImage,
    exposure: initial,
    metrics: baseline.metrics,
    baseline: baseline.metrics,
  }
  if (candidate === initial) return original
  const image = radiance.develop(candidate)
  const proposed = scoreLight(mask, image.data, settings)
  return proposed.score > baseline.score
    ? { image, exposure: candidate, metrics: proposed.metrics, baseline: baseline.metrics }
    : original
}

export const studyMeters = z.array(meterSchema).min(1).max(8)

// Share the linear trace and baseline across all requested meters. Materialize
// every mask before tracing so invalid subjects never start an expensive job.
export async function traceExposureStudy(
  frame: Frame,
  options: TraceOptions,
  meters: z.input<typeof studyMeters>,
) {
  const start = performance.now()
  const selections = new Map<string, ReturnType<typeof meterMask>>()
  const requests = studyMeters.parse(meters).map((settings) => {
    const key = JSON.stringify([settings.region, settings.objects])
    const selection = selections.get(key) ?? meterMask(frame, options.width, options.height, settings)
    selections.set(key, selection)
    return { settings, ...selection }
  })
  const radiance = await traceRadiance(frame, options)
  const initial = frame.scene.exposure
  const baseline = radiance.develop(initial)
  const results = requests.map(({ settings, mask, excludedBackdrop }, i) => {
    const since = i === 0 ? start : performance.now()
    const {
      image,
      exposure,
      metrics,
      baseline: original,
    } = meteredImage(radiance, initial, settings, mask, baseline)
    return {
      ...encodeImage(radiance, exposure, since, image).result,
      imageMetrics: measurePixels(image),
      exposure,
      metrics,
      baseline: original,
      excludedBackdrop,
    }
  })
  return { nativeTraces: 1 as const, results }
}

export async function traceMetered(
  frame: Frame,
  options: TraceOptions,
  meter: z.input<typeof meterSchema> = {},
) {
  return (await traceExposureStudy(frame, options, [meter])).results[0]
}
