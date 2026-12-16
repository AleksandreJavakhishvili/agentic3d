import { clipTime, sourceTime, timingSchema, delayTime } from './animation-clock.js'
import { z } from 'zod'
import type { Scene } from './types.js'

export const aperture = z
  .number()
  .min(0)
  .max(10000)
  .describe('Native orthographic lens diameter in mm, zero disables depth of field')
export const focusDistance = z
  .number()
  .min(0.001)
  .max(40000)
  .describe('Distance from eye to the sharp plane along the view axis in mm')
// JSON serializes -0 as 0. Normalize authored vector keys before a preview
// so their binary animation streams survive a revision round trip.
const coordinate = z
  .number()
  .min(-10000)
  .max(10000)
  .overwrite((v) => v + 0)
const vector = z.tuple([coordinate, coordinate, coordinate])
type Vector = z.infer<typeof vector>

function keys<T extends z.ZodType>(value: T) {
  return z
    .array(z.strictObject({ time: z.number().nonnegative(), value }))
    .min(1)
    .max(1024)
}

const interpolation = z.enum(['step', 'linear', 'smoothstep', 'smootherstep']).optional()
const track = z.union([
  z
    .strictObject({
      target: z.string().regex(/^parts\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.position$/),
      interpolation: z.literal('bspline'),
      keys: keys(vector).min(2),
    })
    .refine(
      ({ keys }) =>
        keys.length >= 2 &&
        keys.every(
          (key, i) => Math.abs(key.time - keys[0].time - i * (keys[1].time - keys[0].time)) < 1e-9,
        ),
      'Use evenly spaced spline controls',
    ),
  z.strictObject({
    target: z.union([
      z.string().regex(/^rigs\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.(target|pole|tipRotation)$/),
      z.enum(['camera.eye', 'camera.target']),
      z
        .string()
        .regex(
          /^(?:parts|instances|prefabs\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.parts)\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.(position|rotation)$/,
        ),
      z.string().regex(/^lights\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.position$/),
    ]),
    interpolation,
    keys: keys(vector),
  }),
  z.strictObject({
    target: z.string().regex(/^lights\.[a-zA-Z][a-zA-Z0-9_-]{0,63}\.power$/),
    interpolation,
    keys: keys(z.number().min(0).max(1e6)),
  }),
  z.strictObject({
    target: z.literal('camera.aperture'),
    interpolation,
    keys: keys(aperture),
  }),
  z.strictObject({
    target: z.literal('camera.focusDistance'),
    interpolation,
    keys: keys(focusDistance),
  }),
  z.strictObject({
    target: z.literal('camera.span'),
    interpolation,
    keys: keys(z.number().min(0.01).max(10000)),
  }),
  z.strictObject({
    target: z.literal('exposure'),
    interpolation,
    keys: keys(z.number().min(-8).max(8)),
  }),
])

export const animationSchema = z
  .strictObject({
    duration: z.number().positive().max(3600).describe('Seconds'),
    loop: z.boolean().optional(),
    timing: timingSchema.optional(),
    tracks: z.array(track).min(1).max(256),
  })
  .superRefine(({ duration, tracks, timing }, ctx) => {
    if (timing) {
      let length = timing.sourceDuration
      for (const [i, d] of timing.delays.entries()) {
        if (d.end > length)
          ctx.addIssue({
            code: 'custom',
            path: ['timing', 'delays', i],
            message: 'Delay exceeds input duration',
          })
        length = delayTime(length, d)
      }
      if (Math.abs(length - duration) > 1e-10)
        ctx.addIssue({
          code: 'custom',
          path: ['duration'],
          message: 'Duration must include every timing delay',
        })
    }
    const seen = new Set<string>()
    let count = 0
    for (const [i, { target, keys }] of tracks.entries()) {
      if (seen.has(target))
        ctx.addIssue({
          code: 'custom',
          path: ['tracks', i, 'target'],
          message: 'Duplicate track ' + target,
        })
      seen.add(target)
      count += keys.length
      for (const [j, key] of keys.entries()) {
        if (key.time > (timing?.sourceDuration ?? duration) || (j > 0 && key.time <= keys[j - 1].time)) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracks', i, 'keys', j, 'time'],
            message: 'Key times must strictly increase within the duration',
          })
          break
        }
      }
    }
    if (count > 16384)
      ctx.addIssue({ code: 'custom', path: ['tracks'], message: 'Limit of 16384 keys exceeded' })
  })

type Animation = z.infer<typeof animationSchema>
function checkedAnimation(scene: Scene & { animation?: Animation }) {
  if (scene.animation === undefined) return
  const animation = animationSchema.parse(scene.animation)
  for (const { target } of animation.tracks) {
    const [group, id, , local] = target.split('.')
    if (group === 'rigs' && !Object.hasOwn(scene.rigs ?? {}, id))
      throw Error('Missing rig for ' + target)
    if (group === 'parts' && !Object.hasOwn(scene.parts ?? {}, id))
      throw Error('Missing authored part for ' + target)
    if (group === 'instances' && !Object.hasOwn(scene.instances ?? {}, id))
      throw Error('Missing instance for ' + target)
    if (
      group === 'prefabs' &&
      (!Object.hasOwn(scene.prefabs ?? {}, id) || !Object.hasOwn(scene.prefabs![id].parts, local))
    )
      throw Error('Missing prefab part for ' + target)
    if (group === 'lights' && !Object.hasOwn(scene.lights, id))
      throw Error('Missing light for ' + target)
  }
  return animation
}

export function validateAnimation(scene: Scene): void {
  checkedAnimation(scene)
}

function angleDelta(a: number, b: number) {
  let delta = b - a
  // Preserve authored turns and the sign of a half turn.
  if (Math.abs(delta) > 180 && Math.abs(delta) < 360) delta -= Math.sign(delta) * 360
  return delta
}

function angle(a: number, b: number, t: number) {
  const value = a + t * angleDelta(a, b)
  // Keep equivalent angles inside the scene's coordinate limits.
  return Math.abs(value) > 10000 ? value % 360 : value
}

function linear(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function progress(u: number, mode?: string) {
  if (mode === 'step') return u >= 1 ? 1 : 0
  if (mode === 'smootherstep') return u * u * u * (10 + u * (6 * u - 15))
  return mode === 'smoothstep' ? u * u * (3 - 2 * u) : u
}

// Upper bound on cumulative rotation in degrees. Summing absolute Euler
// travel keeps authored full turns and reversals that cancel at endpoints.
export function rotationTravel(animation: Animation, track: Animation['tracks'][number]) {
  const { keys, interpolation } = track
  const distance = (a: number | Vector, b: number | Vector, seam = false) => {
    if (typeof a === 'number' || typeof b === 'number') throw Error('Expected rotation keys')
    return a.reduce((sum, x, j) => {
      const delta = angleDelta(x, b[j])
      return sum + Math.abs(seam ? delta - 360 * Math.round(delta / 360) : delta)
    }, 0)
  }
  const lengths = [0]
  for (let i = 1; i < keys.length; i++)
    lengths.push(lengths[i - 1] + distance(keys[i - 1].value, keys[i].value))
  const total = lengths.at(-1)! + distance(keys.at(-1)!.value, keys[0].value, true)
  return (seconds: number) => {
    const time = animationTime(animation, seconds)
    const cycles = animation.loop
      ? Math.round((seconds - clipTime(animation, seconds)) / animation.duration)
      : 0
    const base = cycles * total
    const i = keys.findIndex((k) => k.time >= time)
    if (i < 0) return base + lengths.at(-1)!
    if (!i || keys[i].time === time) return base + lengths[i]
    const u = (time - keys[i - 1].time) / (keys[i].time - keys[i - 1].time)
    return base + linear(lengths[i - 1], lengths[i], progress(u, interpolation))
  }
}

export function trackBasis(
  { keys, interpolation = 'linear' }: Animation['tracks'][number],
  time: number,
): [number, number, number] {
  const i = keys.findIndex((key) => key.time >= time)
  if (i < 0) return [keys.length - 1, keys.length - 1, 0]
  if (!i || time === keys[i].time) return [i, i, 0]
  if (interpolation === 'step') return [i - 1, i - 1, 0]
  const u = (time - keys[i - 1].time) / (keys[i].time - keys[i - 1].time)
  return [i - 1, i, progress(u, interpolation)]
}

// Uniform cubic B-spline. Extrapolate one phantom control on each side
// to pass through both endpoints. Share the exact basis with balance fitting.
export function splineBasis(keys: { time: number }[], time: number): [number, number][] {
  const last = keys.length - 1
  if (time <= keys[0].time || time >= keys[last].time) {
    const k = time <= keys[0].time ? 0 : last
    return [
      [k, 1],
      [k, 0],
      [k, 0],
      [k, 0],
    ]
  }
  const x = ((time - keys[0].time) * last) / (keys[last].time - keys[0].time)
  const i = Math.min(last - 1, Math.floor(x)),
    u = x - i
  let a = (1 - u) ** 3 / 6,
    b = (4 - 6 * u * u + 3 * u ** 3) / 6,
    d = u ** 3 / 6,
    c = 1 - a - b - d
  if (i === 0) {
    b += 2 * a
    c -= a
    a = 0
  }
  if (i + 1 === last) {
    c += 2 * d
    b -= d
    d = 0
  }
  return [
    [Math.max(i - 1, 0), a],
    [i, b],
    [i + 1, c],
    [Math.min(i + 2, last), d],
  ]
}

export function sampleTrack(track: Animation['tracks'][number], time: number) {
  const { target, keys } = track
  if (track.interpolation === 'bspline') {
    const value: Vector = [0, 0, 0]
    for (const [i, w] of splineBasis(track.keys, time)) {
      for (let j = 0; j < 3; j++) value[j] += track.keys[i].value[j] * w
    }
    return value
  }
  const [l, r, t] = trackBasis(track, time)
  if (l === r) return keys[l].value
  const left = keys[l],
    right = keys[r]
  const a = left.value,
    b = right.value
  if (typeof a === 'number' && typeof b === 'number') return linear(a, b, t)
  if (typeof a === 'number' || typeof b === 'number') throw Error('Inconsistent keys for ' + target)
  const mix = target.endsWith('.rotation') || target.endsWith('.tipRotation') ? angle : linear
  return a.map((v, j) => mix(v, b[j], t)) as Vector
}

export function animationTime(animation: Animation, seconds: number) {
  return sourceTime(animation, clipTime(animation, seconds))
}

type Stage = Pick<Scene, 'camera' | 'lights' | 'exposure'>

export function stageTrack(target: string) {
  return target === 'exposure' || target.startsWith('camera.') || target.startsWith('lights.')
}

// Scene has already passed animation validation. Never clone geometry on game ticks.
export function stageSampler(scene: Scene) {
  const { camera, lights, exposure, animation } = scene
  const tracks = animation?.tracks.filter((t) => stageTrack(t.target)) ?? []
  return (seconds: number): Stage => {
    const result = structuredClone({ camera, lights, exposure })
    if (!animation || !tracks.length) return result
    const time = animationTime(animation, seconds)
    for (const track of tracks) {
      const [group, id] = track.target.split('.')
      const value = sampleTrack(track, time)
      if (typeof value === 'number') {
        if (group === 'exposure') result.exposure = value
        else if (group === 'camera' && (id === 'span' || id === 'aperture' || id === 'focusDistance'))
          result.camera[id] = value
        else result.lights[id].power = value
      } else if (group === 'camera') result.camera[id === 'eye' ? 'eye' : 'target'] = [...value]
      else if (group === 'lights') result.lights[id].position = [...value]
    }
    const { eye, target } = result.camera
    if (Math.hypot(...eye.map((v, i) => v - target[i])) < 0.001)
      throw Error('Camera eye and target coincide')
    return result
  }
}
export function rigSampler(scene: Scene) {
  const animation = scene.animation
  const tracks = animation?.tracks.filter((t) => t.target.startsWith('rigs.')) ?? []
  return (seconds: number): Pick<Scene, 'rigs'> => {
    if (!animation || !tracks.length) return {}
    const rigs = structuredClone(scene.rigs!)
    const time = animationTime(animation, seconds)
    for (const track of tracks) {
      const [, id, field] = track.target.split('.')
      const value = sampleTrack(track, time)
      if (typeof value === 'number') throw Error('Expected a rig vector')
      rigs[id][field === 'pole' || field === 'tipRotation' ? field : 'target'] = [...value]
    }
    return { rigs }
  }
}

// Input has already passed scene validation. Geometry, definitions and key
// buffers are read-only for the lifetime of one playback stream.
export function sceneSampler(scene: Scene) {
  const rig = rigSampler(scene)
  const stage = stageSampler(scene)
  const animation = scene.animation
  const tracks = (animation?.tracks ?? [])
    .filter((t) => !stageTrack(t.target) && !t.target.startsWith('rigs.'))
    .map((track) => {
      const [group, id, , local] = track.target.split('.')
      return { track, group, id, local }
    })
  return (seconds: number): Scene => {
    if (!Number.isFinite(seconds)) throw Error('Sample time must be finite')
    const result = { ...scene, ...stage(seconds), ...rig(seconds) }
    if (!animation || !tracks.length) return result
    if (scene.parts) result.parts = structuredClone(scene.parts)
    if (scene.prefabs) result.prefabs = structuredClone(scene.prefabs)
    if (scene.instances) result.instances = structuredClone(scene.instances)
    const time = animationTime(animation, seconds)
    for (const { track, group, id, local } of tracks) {
      const value = sampleTrack(track, time)
      if (typeof value === 'number') throw Error('Expected a transform track')
      const owner =
        group === 'instances'
          ? result.instances![id]
          : group === 'prefabs'
            ? result.prefabs![id].parts[local]
            : result.parts![id]
      owner[track.target.endsWith('.rotation') ? 'rotation' : 'position'] = [...value]
    }
    return result
  }
}

export function sampleScene(scene: Scene, seconds: number): Scene {
  validateAnimation(scene)
  return structuredClone(sceneSampler(scene)(seconds))
}
