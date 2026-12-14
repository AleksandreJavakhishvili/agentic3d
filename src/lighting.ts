import { isDeepStrictEqual } from 'node:util'
import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { qualityShape, type Radiance } from './tracer.js'
import { renderTrial } from './render.js'
import { evaluate, patch } from './scene.js'
import type { patchSchema } from './schema.js'
import type { Frame, Scene } from './types.js'

const fraction = z.number().min(0).max(1)
const regionSchema = z
  .strictObject({ x: fraction, y: fraction, width: fraction.positive(), height: fraction.positive() })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1, 'Region must fit inside the image')

export const lightingShape = {
  ...qualityShape,
  strategy: z
    .literal('camera-fill')
    .optional()
    .describe('Try soft camera fill and favor readable shadows'),
  region: regionSchema.optional().describe('Meter normalized image coordinates from the top left'),
  budget: z.int().min(1).max(8).default(5).describe('Maximum gallery candidates including the baseline'),
  width: z.int().min(64).max(640).default(320),
  height: z.int().min(64).max(640).default(240),
  samples: z.int().min(1).max(32).default(4),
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
const optionsSchema = z.object(lightingShape)
type Changes = z.infer<typeof patchSchema>

// Match the tracer's vertical orthographic span and Z-up camera. A union of
// projected triangles needs no depth buffer because every model surface counts.
function silhouette(
  { scene: { camera }, model }: Frame,
  width: number,
  height: number,
  region?: z.infer<typeof regionSchema>,
) {
  const eye = new Vector3(...camera.eye)
  const target = new Vector3(...camera.target)
  const up = eye.x === target.x && eye.y === target.y ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1)
  const view = new Matrix4().lookAt(eye, target, up).setPosition(eye).invert()
  const scale = height / camera.span
  const mask = new Uint8Array(width * height)
  // Half-open crop in pixel-center coordinates.
  const x0 = region ? Math.ceil(region.x * width - 0.5) : 0
  const y0 = region ? Math.ceil(region.y * height - 0.5) : 0
  const x1 = region ? Math.ceil((region.x + region.width) * width - 0.5) : width
  const y1 = region ? Math.ceil((region.y + region.height) * height - 0.5) : height
  for (const instance of Object.values(model.objects)) {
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
          if (u >= 0 && v >= 0 && u + v <= 1 && a.z + u * (b.z - a.z) + v * (c.z - a.z) <= -0.001)
            mask[y * width + x] = 1
        }
    }
  }
  if (!mask.includes(1))
    throw Error('No foreground pixels. Check camera framing or increase resolution.')
  return mask
}

function measureForeground(mask: Uint8Array, data: Buffer, shadowFloor?: number) {
  let pixels = 0,
    sum = 0,
    squares = 0,
    shadowDeficit = 0,
    clipped = 0
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const r = data[4 * i],
      g = data[4 * i + 1],
      b = data[4 * i + 2]
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const peak = Math.max(r, g, b)
    if (peak >= 254 || peak <= 2) clipped++
    if (shadowFloor) shadowDeficit += Math.max(0, 1 - luma / shadowFloor)
    sum += luma
    squares += luma * luma
    pixels++
  }
  const meanLuma = sum / pixels
  return {
    pixels,
    meanLuma,
    contrast: Math.sqrt(Math.max(0, squares / pixels - meanLuma ** 2)),
    clipping: clipped / pixels,
    ...(shadowFloor !== undefined && { shadowDeficit: shadowDeficit / pixels }),
  }
}

function cameraFill({ camera, lights, exposure }: Scene) {
  const eye = new Vector3(...camera.eye)
  const target = new Vector3(...camera.target)
  // Keep the emitter behind the orthographic ray origins so it cannot obscure the subject.
  const position = eye.clone().addScaledVector(eye.clone().sub(target).normalize(), camera.span * 0.05)
  if (position.toArray().some((v) => Math.abs(v) > 10000)) return
  let id = 'fill'
  for (let i = 1; Object.hasOwn(lights, id); i++) id = 'cameraFill' + i
  const distance = position.distanceTo(target)
  const size = Math.min(1000, Math.max(0.01, distance * 0.8))
  const power = Math.min(1e6, 2 * distance ** 2 * 2 ** -exposure)
  const light: Scene['lights'][string] = {
    position: position.toArray(),
    target: [...camera.target],
    size,
    power,
    color: '#ffffff',
  }
  return { id, light }
}

export async function optimizeLighting(
  scene: Scene,
  revision: number,
  options: z.input<typeof optionsSchema> = {},
) {
  const settings = optionsSchema.parse(options)
  const { budget, width, height, samples, targetLuma, minContrast, maxClipping } = settings
  const frame = evaluate(scene)
  const mask = silhouette(frame, width, height, settings.region)
  const useFill = settings.strategy === 'camera-fill'
  // The search only varies lights and exposure. All other scene fields and
  // sampling settings are fixed for this call. Exposure is applied after tracing.
  const rigs = new Map<string, Radiance>()
  async function trial(changes: Pick<Changes, 'lights' | 'exposure'>, label: string) {
    const candidate = Object.keys(changes).length ? evaluate(patch(scene, changes)) : frame
    const key = JSON.stringify(candidate.scene.lights)
    const cached = rigs.get(key)
    const {
      rgba,
      radiance,
      result: { png },
    } = await renderTrial(
      candidate,
      revision,
      {
        width,
        height,
        samples,
        backend: settings.backend,
        toneMapping: settings.toneMapping,
        denoise: settings.denoise,
        adaptive: settings.adaptive,
        label: 'Lighting · ' + label,
      },
      cached,
    )
    rigs.set(key, radiance)
    const metrics = measureForeground(mask, rgba, useFill ? targetLuma * 0.4 : undefined)
    const loss =
      Math.abs(metrics.meanLuma - targetLuma) / 255 +
      Math.max(0, minContrast - metrics.contrast) / 127.5 +
      2 * Math.max(0, metrics.clipping - maxClipping) +
      (metrics.shadowDeficit ?? 0)
    return {
      changes,
      png,
      metrics,
      backend: radiance.backend,
      reusedRadiance: !!cached,
      score: 100 / (1 + loss),
    }
  }
  const baseline = await trial({}, 'baseline')
  let best = baseline
  const candidates = [best]
  async function consider(changes: Changes, label: string) {
    if (candidates.length >= budget || candidates.some((c) => isDeepStrictEqual(c.changes, changes)))
      return
    const result = await trial(changes, label)
    candidates.push(result)
    if (result.score > best.score) best = result
    return result
  }
  function exposureStep(stops: number, from = best) {
    const changes = { ...from.changes }
    const exposure = Math.max(-8, Math.min(8, (changes.exposure ?? scene.exposure) + stops))
    if (exposure === scene.exposure) delete changes.exposure
    else changes.exposure = exposure
    return consider(changes, 'exposure')
  }
  const correction = (from = best) =>
    Math.max(-3, Math.min(3, (targetLuma - from.metrics.meanLuma) / 45))
  if (useFill) {
    // Correct each rig independently, even when the first fill trial overshoots.
    const fill = cameraFill(scene)
    const filled = fill && (await consider({ lights: { [fill.id]: fill.light } }, 'camera fill'))
    if (filled) await exposureStep(correction(filled), filled)
    await exposureStep(correction(baseline), baseline)
    if (fill && filled) {
      // Try a gentler fill if exposure alone won or the filled subject is already bright.
      const factor = best.changes.lights && best.metrics.meanLuma < targetLuma ? 2 : 0.5
      const power = Math.min(1e6, fill.light.power * factor)
      await consider(
        { ...best.changes, lights: { [fill.id]: { ...fill.light, power } } },
        'fill balance',
      )
    }
  } else {
    await exposureStep(correction())
    const active = Object.keys(scene.lights).filter((id) => scene.lights[id].power > 0)
    const key = active.includes('key') ? 'key' : (active.find((id) => id !== 'fill') ?? active[0])
    const fill = active.includes('fill') && key !== 'fill' ? 'fill' : active.find((id) => id !== key)
    if (key) {
      const anchor = best.changes
      for (const factor of [2, 0.5]) {
        const lights: NonNullable<Changes['lights']> = {}
        for (const id of fill ? [key, fill] : [key]) {
          const original = scene.lights[id].power
          const power = Math.min(1e6, original * (id === key ? factor : 1 / factor))
          if (power !== original) lights[id] = { power }
        }
        if (Object.keys(lights).length) await consider({ ...anchor, lights }, 'balance')
      }
    }
  }
  // Refine around the best measured result, including scenes without active lights.
  for (const step of [correction(), -0.5, 0.5, -1, 1, -0.25, 0.25, -2, 2]) {
    if (candidates.length >= budget) break
    await exposureStep(step)
  }
  return { revision, settings, ...best, candidates, nativeTraces: rigs.size }
}
