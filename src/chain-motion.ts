import { sourceTime } from './animation-clock.js'
import { z } from 'zod'
import { id } from './id.js'
import { animationSchema } from './animation.js'
import { deforms, sampleTimes } from './clip.js'
import { checkChain } from './characters/ik.js'
import { evaluate, frameSampler } from './scene.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { bakeRate } from './glb-motion.js'
import { glbSupportShape, auditGlbSupport } from './support-audit.js'
import { glb } from './glb.js'
import { auditGlbMotion, playbackShape } from './playback-audit.js'
import type { Scene } from './types.js'

const chain = z.strictObject({
  parts: z
    .tuple([id, id, id, id, id])
    .describe(
      'Root joint, first link, middle joint, second link, end joint. Endpoints follow existing transforms.',
    ),
  bend: z
    .tuple([z.number(), z.number(), z.number()])
    .describe('World direction toward which the middle joint bends.'),
})
export const chainMotionShape = {
  chains: z.array(chain).min(1).max(32),
  animation: animationSchema
    .optional()
    .describe(
      'Optional replacement source animation. Defaults to the saved animation. Generated tracks replace prior solutions.',
    ),
  tracks: animationSchema.shape.tracks
    .optional()
    .describe(
      'Replace only these tracks in the saved animation, retaining unrelated motion. Omit animation when using tracks.',
    ),
  fps: bakeRate.default(24),
  support: z
    .strictObject(glbSupportShape)
    .optional()
    .describe('Also require the baked GLB to pass sampled inertial support checks.'),
  bends: playbackShape.bends,
  planted: playbackShape.planted,
  contacts: playbackShape.contacts,
  waypoints: playbackShape.waypoints,
  loop: playbackShape.loop,
  substeps: playbackShape.substeps,
  toleranceMm: playbackShape.toleranceMm,
}
const options = z.strictObject(chainMotionShape)
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const header = 44,
  row = 54
type P = [number, number, number]

export async function animateChains(
  scene: Scene,
  input: z.input<typeof options>,
  module?: WebAssembly.Module,
) {
  const {
    chains,
    animation: replacement,
    tracks: updates,
    fps,
    support,
    ...checks
  } = options.parse(input)
  if (updates && replacement) throw Error('Choose animation or tracks')
  let animation = replacement ?? scene.animation
  if (!animation) throw Error('Supply animation or use a scene with endpoint motion')
  if (updates) {
    const replaced = new Set(updates.map((t) => t.target))
    animation = {
      ...animation,
      tracks: [...animation.tracks.filter((t) => !replaced.has(t.target)), ...updates],
    }
  }
  const { changes, frames, generatedTracks } = solveChains(scene, animation, chains, fps, module)
  const bytes = await glb(evaluate({ ...scene, ...changes }), { shot: false, motion: { fps } })
  const audit = await auditGlbMotion(bytes, { ...checks, chains: chains.map((c) => c.parts) }, module)
  const deliveredSupport = support ? await auditGlbSupport(bytes, support, module) : undefined
  return {
    changes,
    fps,
    passed: audit.passed && (deliveredSupport?.passed ?? true),
    ...(deliveredSupport && { support: deliveredSupport }),
    frames,
    generatedTracks,
    audit,
  }
}

export class ChainReachError extends Error {}

export function chainTargets(chains: z.output<typeof chainMotionShape.chains>) {
  return new Set(
    chains.flatMap(({ parts: [, first, joint, second] }) => [
      'parts.' + first + '.position',
      'parts.' + first + '.rotation',
      'parts.' + joint + '.position',
      'parts.' + second + '.position',
      'parts.' + second + '.rotation',
    ]),
  )
}

// Generate source tracks independently of export so a revision can run
// the same solver and check the final GLB once with all constraints.
export function solveChains(
  scene: Scene,
  animation: NonNullable<Scene['animation']>,
  chains: z.output<typeof chainMotionShape.chains>,
  fps: number,
  module?: WebAssembly.Module,
  edit?: { start: number; end: number; controls: string[] },
) {
  if (scene.physics) throw Error('Use authored part motion without simulation for chain baking')
  const source = evaluate({ ...scene, animation })
  const parts = source.scene.parts ?? {}
  const outputs = new Set<string>()
  const targets = chainTargets(chains)
  for (const { parts: ids } of chains) {
    if (new Set(ids).size !== 5) throw Error('Chain requires five distinct parts')
    for (const name of ids) {
      if (!Object.hasOwn(parts, name) || deforms(scene, name))
        throw Error('Expected a rigid authored part: ' + name)
    }
    for (const i of [1, 2, 3]) {
      const name = ids[i]
      if (outputs.has(name)) throw Error('Shared chain output: ' + name)
      outputs.add(name)
    }
  }
  for (const { parts: ids } of chains) {
    for (const [i, name] of ids.entries()) {
      if ((i === 0 || i === 4) && outputs.has(name))
        throw Error('Endpoint is driven by another chain: ' + name)
      for (let parent = parts[name].parent; parent; parent = parts[parent].parent) {
        if (outputs.has(parent)) throw Error('Driven chain ancestor: ' + parent)
      }
    }
  }
  if (animation.duration > 60 || animation.duration * fps > 1023)
    throw Error('Chain bake exceeds 60 seconds or 1024 samples')
  const grid = sampleTimes(animation.duration, fps)
  const times = edit ? grid.filter((t) => t >= edit.start && t <= edit.end) : grid
  let preservedCount = 0
  if (edit) {
    if (edit.controls.some((c) => targets.has(c))) throw Error('Cannot fit a control driven by a chain')
    if (times[0] !== edit.start || times.at(-1) !== edit.end || times.length < 3)
      throw Error('Chain edit needs aligned bake boundaries and an interior sample')
    for (const target of targets) {
      const track = animation.tracks.find((t) => t.target === target)
      if (
        !track ||
        (track.interpolation ?? 'linear') !== 'linear' ||
        !track.keys.some((k) => k.time === edit.start) ||
        !track.keys.some((k) => k.time === edit.end)
      )
        throw Error('Expected existing linear chain keys at both anchors: ' + target)
      const outside = track.keys.filter((k) => k.time < edit.start || k.time > edit.end).length
      if (outside + times.length > 1024) throw Error('Chain revision exceeds 1024 keys: ' + target)
      preservedCount += outside
    }
  }
  const authoredTimes = times.map((t) => sourceTime(animation, t))
  const tracks = animation.tracks.filter((t) => !targets.has(t.target))
  if (
    preservedCount + times.length * targets.size + tracks.reduce((n, t) => n + t.keys.length, 0) >
    16384
  )
    throw Error('Chain bake exceeds 16384 keys')
  const sample = frameSampler(source)
  const jobs = chains.map(({ parts: ids, bend }) => {
    const batch = fixedBatch('chain_motion_v1', header + times.length * row, module)
    const rest = ids.map((id) => source.model.objects[id].matrix)
    batch.packet.set([
      ...bend,
      ...rest[0].slice(12, 15),
      ...rest[2].slice(12, 15),
      ...rest[4].slice(12, 15),
      ...rest[1],
      ...rest[3],
    ])
    return { ids, batch }
  })
  for (const [i, time] of times.entries()) {
    const objects = sample(time).model.objects
    for (const { ids, batch } of jobs) {
      let offset = header + i * row
      for (const id of [ids[0], ids[4]]) {
        batch.packet.set(objects[id].matrix.slice(12, 15), offset)
        offset += 3
      }
      for (const id of [ids[2], ids[1], ids[3]]) {
        const parent = parts[id].parent
        batch.packet.set(parent ? objects[parent].matrix : identity, offset)
        offset += 16
      }
    }
  }
  for (const { ids, batch } of jobs) {
    const code = batch.run()
    try {
      checkChain(code)
    } catch (error) {
      const Failure = code === -2 || code === -3 ? ChainReachError : Error
      throw new Failure(ids[2] + ' at ' + times[batch.packet[0]] + ' s: ' + (error as Error).message)
    }
    function write(id: string, channel: 'position' | 'rotation', start: number) {
      const target = 'parts.' + id + '.' + channel
      const keys = authoredTimes.map((time, i) => {
        const offset = header + i * row + start
        const value: P = [batch.packet[offset], batch.packet[offset + 1], batch.packet[offset + 2]]
        return { time, value }
      })
      if (edit) {
        // Never replace an anchor or an authored pose outside the edit.
        const prior = animation.tracks.find((t) => t.target === target)!
        const preserved = prior.keys.map(({ time, value }) => {
          if (typeof value === 'number') throw Error('Expected a vector track: ' + target)
          return { time, value }
        })
        keys.splice(keys.length - 1, 1, ...preserved.filter((k) => k.time >= edit.end))
        keys.splice(0, 1, ...preserved.filter((k) => k.time <= edit.start))
      }
      tracks.push({ target, interpolation: 'linear', keys })
    }
    write(ids[2], 'position', 0)
    write(ids[1], 'position', 3)
    write(ids[1], 'rotation', 6)
    write(ids[3], 'position', 9)
    write(ids[3], 'rotation', 12)
  }
  if (edit) {
    const order = new Map(animation.tracks.map((track, i) => [track.target, i]))
    tracks.sort((a, b) => order.get(a.target)! - order.get(b.target)!)
  }
  const changes = { animation: { ...animation, tracks } }

  return { changes, frames: times.length, generatedTracks: targets.size }
}
