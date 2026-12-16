import { z } from 'zod'
import { fixedBatch } from './physics/rigid-runtime.js'
import { bakeRate } from './glb-motion.js'
import { optimizeMotion, optimizeMotionShape } from './optimize-motion.js'
import { evaluate } from './scene.js'
import type { Scene } from './types.js'

export const smoothMotionShape = {
  fps: bakeRate.describe('Output fps, an integer multiple of each selected source rate.'),
  controls: z
    .array(z.string().min(1).max(256))
    .min(1)
    .max(256)
    .refine((a) => new Set(a).size === a.length, 'Duplicate control')
    .optional()
    .describe(
      'Part position and rotation tracks. Defaults to all such tracks with at least three keys.',
    ),
  geometry: optimizeMotionShape.geometry,
  support: optimizeMotionShape.support,
  gaps: optimizeMotionShape.gaps,
  selfContact: optimizeMotionShape.selfContact,
}
const schema = z.strictObject(smoothMotionShape)
type Track = NonNullable<Scene['animation']>['tracks'][number]
const eligible = /^parts\.[^.]+\.(position|rotation)$/

function interpolate(
  track: Track,
  count: number,
  duration: number,
  loop: boolean,
  module?: WebAssembly.Module,
): Track {
  const { target, keys } = track
  const steps = (count - 1) / (keys.length - 1)
  if (!eligible.test(target) || keys.length < 3 || (track.interpolation ?? 'linear') !== 'linear')
    throw Error('Expected a linear part track with at least three keys: ' + target)
  if (!Number.isInteger(steps) || steps < 2)
    throw Error('Choose a higher integer multiple of the source rate: ' + target)
  const batch = fixedBatch('resample_v1', 3 + count * 3, module)
  batch.packet.set([keys.length, steps, Number(loop)])
  const rotation = target.endsWith('.rotation')
  for (const [i, { time, value }] of keys.entries()) {
    if (typeof value === 'number' || Math.abs(time - (duration * i) / (keys.length - 1)) > 1e-9)
      throw Error('Expected uniform vector keys spanning the clip: ' + target)
    if (rotation && i && value.some((v, j) => Math.abs(v - batch.packet[3 * i + j]) > 180))
      throw Error('Unwrap and subdivide rotations before smoothing: ' + target)
    batch.packet.set(value, 3 + 3 * i)
  }
  if (batch.run()) throw Error('Check loop endpoint equality and coordinate limits: ' + target)
  const p = batch.packet
  const expanded = Array.from({ length: count }, (_, i) => {
    const offset = 3 + 3 * i
    const value: [number, number, number] = [p[offset], p[offset + 1], p[offset + 2]]
    if (rotation && i && value.some((v, j) => Math.abs(v - p[offset - 3 + j]) > 180))
      throw Error('Subdivide rotation further: ' + target)
    return { time: i % steps === 0 ? keys[i / steps].time : (duration * i) / (count - 1), value }
  })
  return { target, interpolation: 'linear', keys: expanded }
}

export async function smoothMotion(
  scene: Scene,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const { fps, controls, ...checks } = schema.parse(input)
  const { changes, chosen } = resampleControls(scene, fps, controls, module)
  const report = await optimizeMotion(
    evaluate({ ...scene, ...changes }),
    { ...checks, candidates: [fps] },
    module,
  )
  return { ...report, controls: [...chosen], changes: report.passed ? changes : null }
}

export function resampleControls(
  scene: Scene,
  fps: number,
  controls?: string[],
  module?: WebAssembly.Module,
) {
  const animation = scene.animation
  if (!animation || animation.timing || scene.physics)
    throw Error('Smooth an authored clip before simulation or retiming')
  const { duration, tracks, loop } = animation
  const count = Math.round(duration * fps) + 1
  if (Math.abs(duration * fps - count + 1) > 1e-9 || count > 1024)
    throw Error('Expected a whole number of frames and at most 1024 keys')
  const chosen = new Set(
    controls ?? tracks.filter((t) => eligible.test(t.target) && t.keys.length >= 3).map((t) => t.target),
  )
  if (!chosen.size || tracks.filter((t) => chosen.has(t.target)).length !== chosen.size)
    throw Error('Choose existing animated part controls')
  if (tracks.reduce((n, t) => n + (chosen.has(t.target) ? count : t.keys.length), 0) > 16384)
    throw Error('Smoothing exceeds 16384 keys')
  const changes = {
    animation: {
      ...animation,
      tracks: tracks.map((t) =>
        chosen.has(t.target) ? interpolate(t, count, duration, !!loop, module) : t,
      ),
    },
  }

  return { changes, chosen }
}
