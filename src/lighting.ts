import { exposureChoice, meterShape, meterMask, silhouette, scoreLight } from './metering.js'
import { isDeepStrictEqual } from 'node:util'
import { basis } from './optics.js'
import { Vector3 } from 'three'
import { z } from 'zod'
import { qualityShape, renderDimensions, type Radiance } from './tracer.js'
import { renderTrial } from './render.js'
import { evaluate, validateLights } from './scene.js'
import { sceneSchema, type patchSchema } from './schema.js'
import type { Frame, Scene } from './types.js'

export const lightingShape = {
  ...qualityShape,
  ...meterShape,
  strategy: z
    .enum(['camera-fill', 'exposure', 'studio'])
    .optional()
    .describe('Compare camera-relative studio panels, camera fill or single-trace exposure'),
  budget: z.int().min(1).max(8).default(5).describe('Maximum previews including the baseline'),
  verify: z
    .strictObject({
      ...renderDimensions,
      alternatives: z
        .int()
        .min(1)
        .max(7)
        .default(1)
        .describe('Maximum distinct changed lighting rigs to compare against original lights'),
    })
    .optional()
    .describe('Recheck exact preview edits at these dimensions and samples before selecting the winner'),
  width: z.int().min(64).max(640).default(320),
  height: z.int().min(64).max(640).default(240),
  samples: z.int().min(1).max(32).default(4),
}
const optionsSchema = z.object(lightingShape)
type Changes = Pick<z.infer<typeof patchSchema>, 'lights' | 'exposure'>
const rigSchema = sceneSchema.pick({ lights: true, exposure: true })

function relight(frame: Frame, changes: Changes): Frame {
  const lights = { ...frame.scene.lights }
  for (const [id, fields] of Object.entries(changes.lights ?? {}))
    lights[id] = { ...lights[id], ...fields }
  const rig = rigSchema.parse({ lights, exposure: changes.exposure ?? frame.scene.exposure })
  validateLights(rig.lights)
  return { scene: { ...frame.scene, ...rig }, model: frame.model }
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

// Positions follow the camera even when its target is far from the origin.
// Scale power with distance squared so a change of scene units preserves light.
function* studioRigs({ camera, lights }: Scene) {
  const { right, up, forward } = basis(camera.eye, camera.target)
  const target = new Vector3(...camera.target)
  const distance = camera.span * 1.35
  const size = (scale: number) => Math.max(0.01, Math.min(1000, scale * distance))
  const names = ['studioKey', 'studioFill', 'studioRim'].map((name) => {
    let id = name
    for (let i = 1; Object.hasOwn(lights, id); i++) id = name + i
    return id
  })
  const existing = Object.values(lights).reduce(
    (sum, l) =>
      sum +
      l.power / Math.max(camera.span ** 2 * 0.01, target.distanceToSquared(new Vector3(...l.position))),
    0,
  )
  const power = Math.min(1e6, Math.max(6, existing * 2) * distance ** 2)
  const styles = [
    { name: 'soft', rise: 0.95, front: 0.84, width: 1, fill: 0.48, rim: 0.65, gain: 1 },
    { name: 'strip', rise: 0.48, front: 0.84, width: 0.2, fill: 0.16, rim: 1, gain: 1 },
    { name: 'side', rise: 0.48, front: 0.48, width: 0.38, fill: 0.05, rim: 0.45, gain: 5 },
  ]
  for (const side of [-1, 1])
    for (const style of styles) {
      const rig: Scene['lights'] = {}
      function panel(
        index: number,
        x: number,
        y: number,
        z: number,
        w: number,
        h: number,
        strength: number,
      ) {
        const direction = right
          .clone()
          .multiplyScalar(x * side)
          .addScaledVector(up, y)
          .addScaledVector(forward, -z)
          .normalize()
        const position = target.clone().addScaledVector(direction, distance).toArray()
        if (position.some((v) => Math.abs(v) > 10000)) return
        rig[names[index]] = {
          position,
          target: [...camera.target],
          size: size(w),
          height: size(h),
          power: Math.min(1e6, power * strength * style.gain),
          color: '#ffffff',
        }
      }
      panel(0, 1, style.rise, style.front, style.width, 1.15, 1)
      panel(1, -1, 0.12, 1.25, 1.1, 1, style.fill)
      panel(2, -1, 0.88, -0.7, 0.28, 1.2, style.rim)
      if (Object.keys(rig).length === 3)
        yield { lights: rig, label: style.name + (side < 0 ? ' left' : ' right') }
    }
}

export async function optimizeLighting(
  input: Scene,
  revision: number,
  options: z.input<typeof optionsSchema> = {},
) {
  const settings = optionsSchema.parse(options)
  const { budget, width, height, samples, targetLuma } = settings
  const frame = evaluate(input)
  const { scene } = frame
  const { mask, excludedBackdrop } = meterMask(frame, width, height, settings)
  const { verify } = settings
  const sameSize = verify?.width === width && verify.height === height
  // Keep the subject identical when final verification changes resolution.
  const finalSelection =
    settings.objects === 'auto'
      ? {
          ...settings,
          objects: excludedBackdrop
            ? Object.keys(frame.model.objects).filter((id) => id !== excludedBackdrop)
            : undefined,
        }
      : settings
  const finalMask =
    verify && !sameSize ? silhouette(frame, verify.width, verify.height, finalSelection) : mask
  const studio = settings.strategy === 'studio'
  const useFill = settings.strategy === 'camera-fill' || studio
  // A cache is valid for one resolution and sampling budget only.
  // Exposure is applied after tracing, so exposure-only edits share an image.
  const rigs = new Map<string, Radiance>()
  let nativeTraces = 0
  async function trial(changes: Changes, label: string, final = false) {
    const dimensions = final && verify ? verify : settings
    const candidate = Object.keys(changes).length ? relight(frame, changes) : frame
    const key = JSON.stringify(candidate.scene.lights)
    const cached = rigs.get(key)
    const {
      rgba,
      radiance,
      exposure,
      result: { png, renderId },
    } = await renderTrial(
      candidate,
      revision,
      {
        width: dimensions.width,
        height: dimensions.height,
        samples: dimensions.samples,
        backend: settings.backend,
        toneMapping: settings.toneMapping,
        denoise: settings.denoise,
        sampler: settings.sampler,
        sampleSeed: settings.sampleSeed,
        adaptive: settings.adaptive,
        label: 'Lighting · ' + label,
      },
      cached,
      !final && studio && changes.lights
        ? (r) => exposureChoice(mask, r, scene.exposure, settings, true)
        : undefined,
    )
    if (!cached) nativeTraces++
    // The studio search never revisits an added rig. Release those buffers
    // after scoring instead of retaining six full linear images.
    if (!changes.lights || (!studio && !final)) rigs.set(key, radiance)
    const { metrics, score } = scoreLight(final ? finalMask : mask, rgba, settings, useFill)
    return {
      changes: exposure === candidate.scene.exposure ? changes : { ...changes, exposure },
      png,
      renderId,
      metrics,
      backend: radiance.backend,
      reusedRadiance: !!cached,
      score,
    }
  }
  const baseline = await trial({}, 'baseline')
  let best = baseline
  const candidates = [best]
  async function finish() {
    const preview = { revision, settings, excludedBackdrop, ...best, candidates, nativeTraces }
    if (!verify) return { ...preview, verification: undefined }
    const ranked = candidates.map((c, i) => ({ c, i })).sort((a, b) => b.c.score - a.c.score)
    const original = ranked.find(({ c }) => !c.changes.lights)!
    const selected = new Set([0, original.i])
    const keys = new Set<string>()
    for (const { c, i } of ranked) {
      if (!c.changes.lights) continue
      const key = JSON.stringify(relight(frame, c.changes).scene.lights)
      if (keys.has(key)) continue
      keys.add(key)
      selected.add(i)
      if (keys.size === verify.alternatives) break
    }
    // Keep original-light exposures together so a single trace covers both.
    // No preview radiance is valid at different quality settings.
    rigs.clear()
    const finals = []
    for (const i of selected) {
      const c = candidates[i]
      if (c.changes.lights) rigs.clear()
      const result =
        sameSize && verify.samples === samples ? c : await trial(c.changes, 'final ' + (i + 1), true)
      // Keep edit patches in the preview list only. A rig can contain many panels.
      const { changes, ...measurement } = result
      finals.push({ ...measurement, previewIndex: i })
    }
    const winner = finals.reduce((a, b) => (a.score >= b.score ? a : b))
    return {
      ...preview,
      ...winner,
      changes: candidates[winner.previewIndex].changes,
      nativeTraces,
      verification: {
        previewWinner: candidates.indexOf(best),
        winner: winner.previewIndex,
        nativeTraces: nativeTraces - preview.nativeTraces,
        candidates: finals,
      },
    }
  }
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
  if (settings.strategy === 'exposure' || studio) {
    if (budget > 1) {
      const radiance = rigs.get(JSON.stringify(scene.lights))!
      const exposure = exposureChoice(mask, radiance, scene.exposure, settings, studio)
      if (exposure !== scene.exposure) await consider({ exposure }, 'automatic exposure')
    }
    if (studio && candidates.length < budget) {
      for (const { lights, label } of studioRigs(scene)) {
        await consider({ lights }, label)
        if (candidates.length >= budget) break
      }
    }
    return finish()
  }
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
  return finish()
}
