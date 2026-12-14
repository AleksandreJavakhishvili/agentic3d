import { z } from 'zod'
import type { Scene } from './types.js'

const coordinate = z.number().min(-10000).max(10000)
const vector = z.tuple([coordinate, coordinate, coordinate])
type Vector = z.infer<typeof vector>

function keys<T extends z.ZodType>(value: T) {
  return z
    .array(z.strictObject({ time: z.number().nonnegative(), value }))
    .min(1)
    .max(1024)
}

const interpolation = z.enum(['step', 'linear', 'smoothstep']).optional()
const track = z.union([
  z.strictObject({
    target: z.union([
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
    tracks: z.array(track).min(1).max(256),
  })
  .superRefine(({ duration, tracks }, ctx) => {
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
        if (key.time > duration || (j > 0 && key.time <= keys[j - 1].time)) {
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

function angle(a: number, b: number, t: number) {
  let delta = b - a
  // Preserve authored turns and the sign of a half turn.
  if (Math.abs(delta) > 180 && Math.abs(delta) < 360) delta -= Math.sign(delta) * 360
  const value = a + t * delta
  // Keep equivalent angles inside the scene's coordinate limits.
  return Math.abs(value) > 10000 ? value % 360 : value
}

function linear(a: number, b: number, t: number) {
  return a + (b - a) * t
}

export function sampleTrack(
  { target, keys, interpolation = 'linear' }: Animation['tracks'][number],
  time: number,
) {
  const i = keys.findIndex((key) => key.time >= time)
  if (i < 0) return keys[keys.length - 1].value
  const right = keys[i]
  if (!i || time === right.time) return right.value
  const left = keys[i - 1]
  if (interpolation === 'step') return left.value
  const u = (time - left.time) / (right.time - left.time)
  const t = interpolation === 'smoothstep' ? u * u * (3 - 2 * u) : u
  const a = left.value,
    b = right.value
  if (typeof a === 'number' && typeof b === 'number') return linear(a, b, t)
  if (typeof a === 'number' || typeof b === 'number') throw Error('Inconsistent keys for ' + target)
  const mix = target.endsWith('.rotation') ? angle : linear
  return a.map((v, j) => mix(v, b[j], t)) as Vector
}

export function animationTime(animation: Animation, seconds: number) {
  const { duration, loop } = animation
  let time = loop ? seconds % duration : Math.max(0, Math.min(seconds, duration))
  if (time < 0) time += duration
  return time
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
        else if (group === 'camera') result.camera.span = value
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
// Input has already passed scene validation. Geometry, definitions and key
// buffers are read-only for the lifetime of one playback stream.
export function sceneSampler(scene: Scene) {
  const stage = stageSampler(scene)
  const animation = scene.animation
  const tracks = (animation?.tracks ?? [])
    .filter((t) => !stageTrack(t.target))
    .map((track) => {
      const [group, id, , local] = track.target.split('.')
      return { track, group, id, local }
    })
  return (seconds: number): Scene => {
    if (!Number.isFinite(seconds)) throw Error('Sample time must be finite')
    const result = { ...scene, ...stage(seconds) }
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
