import { trackBasis } from '../animation.js'
import { playbackTime, sourceTime, timeWindow } from '../animation-clock.js'
import { z } from 'zod'
import { id } from '../id.js'
import { sampleTimes } from '../clip.js'
import { bakeSchema, bakeSettings } from '../glb-motion.js'
import { auditGlbSelfContact } from '../playback-audit.js'
import { glb } from '../glb.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { evaluate, patch } from '../scene.js'
import { auditGlbTrajectory, trajectoryShape } from '../trajectory.js'
import type { Frame } from '../types.js'
import { auditSkin } from './audit.js'
import type { P } from './sculpt.js'

const anchorList = z
  .array(
    z.strictObject({
      vertex: z.number().int().nonnegative(),
      anchorMm: z.tuple([z.number(), z.number(), z.number()]),
    }),
  )
  .min(3)
  .max(256)
  .describe('Noncollinear bind vertices and desired fixed world points in Z-up mm.')
const group = z.strictObject({
  object: id,
  followers: z.array(id).max(32).default([]).describe('Other rigs sharing this tip and bind axes.'),
  anchors: anchorList,
  hold: timeWindow
    .optional()
    .describe(
      'Repair existing world controls within this playback window. Swings split it into stances and check the existing transitions.',
    ),
  swings: z
    .array(
      z.strictObject({
        release: z.number().positive(),
        land: z.number().positive(),
        liftMm: z.number().positive(),
        anchors: anchorList,
      }),
    )
    .max(32)
    .default([])
    .describe(
      'Ordered release and landing times in seconds, minimum lift in mm and anchors for each next stance. Omit hold to generate swing keys.',
    ),
})
export const fitContactsShape = {
  groups: z.array(group).min(1).max(32),
  motion: bakeSchema,
  hz: trajectoryShape.hz,
  pinSubdivisions: trajectoryShape.pinSubdivisions,
  kinematics: trajectoryShape.kinematics,
  toleranceMm: trajectoryShape.toleranceMm,
  contactToleranceMm: z.number().positive().default(0.05),
}
const schema = z.strictObject(fitContactsShape)

function solve(
  frame: Frame,
  { object, anchors }: Pick<z.output<typeof group>, 'object' | 'anchors'>,
  module?: WebAssembly.Module,
) {
  const part = frame.scene.parts![object]
  const rig = frame.scene.rigs![object]
  const points = frame.model.meshes['asset-' + part.asset].positions
  const task = fixedBatch('contact_fit_v1', 6 + anchors.length * 6, module)
  task.packet.set([...part.dimensions, ...rig.tip])
  for (const [i, { vertex, anchorMm }] of anchors.entries()) {
    if (vertex >= points.length / 3) throw Error('Invalid contact vertex: ' + object)
    task.packet.set(points.slice(3 * vertex, 3 * vertex + 3), 6 + 6 * i)
    task.packet.set(anchorMm, 9 + 6 * i)
  }
  const code = task.run()
  if (code === -2) throw Error('Choose noncollinear contact vertices and anchors: ' + object)
  if (code) throw Error('Invalid contact fit: ' + object)
  const [x, y, z, rx, ry, rz, errorMm] = task.packet
  return { object, errorMm, target: [x, y, z] as P, tipRotation: [rx, ry, rz] as P }
}

type Key = { time: number; value: P }
function swingKeys(
  a: P,
  b: P,
  release: number,
  land: number,
  lift: number,
  module?: WebAssembly.Module,
) {
  const batch = fixedBatch('contact_swing_v1', 4 * 17, module)
  batch.packet.set([...a, ...b, release, land, lift])
  if (batch.run()) throw Error('Invalid swing trajectory')
  const keys: Key[] = []
  for (let i = 0; i < batch.packet.length; i += 4) {
    const [time, x, y, z] = batch.packet.subarray(i, i + 4)
    keys.push({ time, value: [x, y, z] })
  }
  return keys
}

type Animation = NonNullable<Frame['scene']['animation']>
type Hold = z.output<typeof timeWindow>

// Replace only the controls contributing to a measured slip. Clip their
// influence to the stance by inserting boundary keys, preserving all
// authored keys outside it and each channel's interpolation.
function repairHold(
  animation: Animation,
  frame: Frame,
  names: string[],
  pose: ReturnType<typeof solve>,
  hold: Hold,
  sample: number,
) {
  const time = sourceTime(animation, sample)
  const edited = new Set<number>()
  for (const name of names) {
    const rig = frame.scene.rigs![name]
    for (const field of ['target', 'tipRotation'] as const) {
      const target = 'rigs.' + name + '.' + field
      const track = animation.tracks.find((t) => t.target === target)
      if (track?.interpolation === 'bspline') throw Error('Unexpected spline on rig control: ' + target)
      const rest = rig[field]
      if (!track && rest?.every((x, i) => Math.abs(x - pose[field][i]) < 1e-12)) continue
      if (!track && !rest) throw Error('Windowed repair needs explicit world tip orientation: ' + name)
      const keys: Key[] = track ? track.keys.map((k) => ({ time: k.time, value: k.value as P })) : []
      // The inverse clock can return the next representable float for an
      // exact key. Reuse the key when it plays at the requested boundary.
      const boundary = (seconds: number) =>
        keys.find((k) => playbackTime(animation, k.time) === seconds)?.time ??
        sourceTime(animation, seconds)
      const start = boundary(hold.start)
      const end = boundary(hold.end)
      const last = animation.timing?.sourceDuration ?? animation.duration
      // A track holds its first and last values beyond the authored keys.
      // Retain those poses when the window cuts through an end segment.
      if (start > 0 && (!keys.length || keys[0].time >= start))
        keys.unshift({ time: 0, value: keys[0]?.value ?? rest! })
      if (end < last && (!keys.length || keys[keys.length - 1].time <= end))
        keys.push({ time: last, value: keys.at(-1)?.value ?? rest! })
      const channel = { target, interpolation: track?.interpolation, keys }
      const selected = new Set([start, end])
      if (keys.length) {
        const [a, b] = trackBasis(channel, Math.max(start, Math.min(time, end)))
        for (const i of [a, b])
          if (keys[i].time >= start && keys[i].time <= end) selected.add(keys[i].time)
      }
      let changed = false
      for (const t of selected) {
        const key = keys.find((k) => k.time === t)
        if (key && key.value.every((x, i) => x === pose[field][i])) continue
        if (key) key.value = pose[field]
        else keys.push({ time: t, value: pose[field] })
        changed = true
        edited.add(t)
      }
      if (!changed) continue
      keys.sort((a, b) => a.time - b.time)
      if (track) animation.tracks[animation.tracks.indexOf(track)] = channel
      else animation.tracks.push(channel)
    }
  }
  return [...edited].sort((a, b) => a - b)
}

export async function fitContacts(
  frame: Frame,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const { groups, motion, hz, toleranceMm, contactToleranceMm, pinSubdivisions, kinematics } =
    schema.parse(input)
  const { scene } = frame
  const { duration } = bakeSettings(scene, motion)
  if (duration * hz > 599) throw Error('Choose at most 600 skin samples')
  const objects = groups.flatMap((g) => [g.object, ...g.followers])
  if (objects.length > 128 || new Set(objects).size !== objects.length)
    throw Error('Choose up to 128 distinct contact rigs')
  const holds = groups.filter((g) => g.hold)
  const windowed = new Set(holds.flatMap((g) => [g.object, ...g.followers]))
  for (const name of objects) {
    if (!Object.hasOwn(scene.rigs ?? {}, name)) throw Error('Missing contact rig: ' + name)
    if (windowed.has(name)) {
      if (scene.rigs![name].targetSpace !== 'world')
        throw Error('Windowed repair needs world targets: ' + name)
      continue
    }
    if (
      scene.animation?.tracks.some(
        (t) => t.target === 'rigs.' + name + '.target' || t.target === 'rigs.' + name + '.tipRotation',
      )
    )
      throw Error('Cannot replace animated end control: ' + name)
  }
  const pins: NonNullable<z.input<typeof trajectoryShape.pins>> = []
  const fits = []
  const rigs: Record<string, { targetSpace: 'world'; target: P; tipRotation: P }> = {}
  const animation = scene.animation
  const tracks = [...(animation?.tracks ?? [])]
  const skinTimes = new Set(sampleTimes(duration, hz))
  const moving = groups.some((g) => g.swings.length)
  if (moving && (!animation || duration !== animation.duration))
    throw Error('Swings require the full authored animation duration')
  if (holds.length && (!animation || duration !== animation.duration))
    throw Error('Windowed repair requires the full authored animation duration')
  const stances: { object: string; followers: string[]; hold: Hold; pose: ReturnType<typeof solve> }[] =
    []
  const repairs: { object: string; hold: Hold; sample: number; authoredTimes: number[] }[] = []
  for (const { object, followers, anchors, swings, hold } of groups) {
    if (hold && hold.end > duration) throw Error('Choose a hold within the clip: ' + object)
    const poses = [anchors, ...swings.map((s) => s.anchors)]
    const vertices = new Set(anchors.map((a) => a.vertex))
    if (
      swings.length &&
      poses.some(
        (list) =>
          list.length !== vertices.size ||
          new Set(list.map((a) => a.vertex)).size !== vertices.size ||
          list.some((a) => !vertices.has(a.vertex)),
      )
    )
      throw Error('Every stance needs the same distinct contact vertices: ' + object)
    const keys: Key[] = [],
      rotations: Key[] = []
    const solved = poses.map((anchors) => solve(frame, { object, anchors }, module))
    fits.push(...solved)
    for (const [i, list] of poses.entries()) {
      const start = i ? swings[i - 1].land : (hold?.start ?? 0)
      const swing = swings[i]
      const end = swing?.release ?? hold?.end ?? duration
      if (
        start >= end ||
        end > duration ||
        (swing && (end >= swing.land || swing.land >= duration || swing.liftMm <= contactToleranceMm))
      )
        throw Error('Require separated stance windows and lift above tolerance: ' + object)
      if (hold) {
        stances.push({ object, followers, hold: { start, end }, pose: solved[i] })
        skinTimes.add(start)
        skinTimes.add(end)
      }
      for (const a of list) pins.push({ ...a, object, start, end, toleranceMm: contactToleranceMm })
      if (!swing) continue
      const next = new Map(swing.anchors.map((a) => [a.vertex, a.anchorMm]))
      for (const { vertex, anchorMm } of list) {
        const [x, y, z] = anchorMm
        const floor = Math.min(z, next.get(vertex)![2])
        pins.push({
          object,
          vertex,
          start: end,
          end: swing.land,
          anchorMm: [x, y, floor],
          minRiseMm: swing.liftMm,
          toleranceMm: contactToleranceMm,
        })
      }
      // A repair keeps the authored swing. Include its control times in
      // the skin audit and apply the same lift and floor checks as a new swing.
      if (hold && animation) {
        skinTimes.add((end + swing.land) / 2)
        for (const name of [object, ...followers]) {
          for (const track of animation.tracks) {
            if (!track.target.startsWith('rigs.' + name + '.')) continue
            for (const key of track.keys) {
              const t = playbackTime(animation, key.time)
              if (t > end && t < swing.land) skinTimes.add(t)
            }
          }
        }
        continue
      }
      keys.push(
        ...swingKeys(solved[i].target, solved[i + 1].target, end, swing.land, swing.liftMm, module),
      )
      rotations.push(
        { time: end, value: solved[i].tipRotation },
        { time: swing.land, value: solved[i + 1].tipRotation },
      )
    }
    if (pins.length > 256) throw Error('Select up to 256 contact and swing checks')
    if (hold) continue
    for (const key of keys) skinTimes.add(key.time)
    if (animation?.timing)
      for (const key of [...keys, ...rotations]) key.time = sourceTime(animation, key.time)
    for (const name of [object, ...followers]) {
      rigs[name] = { targetSpace: 'world', target: solved[0].target, tipRotation: solved[0].tipRotation }
      if (keys.length)
        tracks.push(
          { target: 'rigs.' + name + '.target', interpolation: 'linear', keys },
          { target: 'rigs.' + name + '.tipRotation', interpolation: 'smootherstep', keys: rotations },
        )
    }
  }
  if (skinTimes.size > 600) throw Error('Choose at most 600 skin samples including swing keys')
  if (fits.some((f) => f.errorMm > contactToleranceMm))
    return { status: 'inconsistent' as const, fits, changes: null }
  const changes = {
    rigs,
    ...((moving || holds.length) && animation ? { animation: { ...animation, tracks } } : {}),
  }
  const check = async (f: Frame) => {
    const bytes = await glb(f, { motion, shot: false })
    const selfContact = await auditGlbSelfContact(bytes, { objects }, module)
    const report = await auditGlbTrajectory(
      f,
      bytes,
      { objects, hz, toleranceMm, pins, duration, pinSubdivisions, kinematics },
      module,
    )
    const worst = (kind: 'source' | 'delivered') => {
      const point = report.contacts
        .filter((c) => !c.minRiseMm)
        .reduce((a, b) => (a[kind].driftMm >= b[kind].driftMm ? a : b))
      return { object: point.object, vertex: point.vertex, ...point[kind] }
    }
    return {
      passed: report.passed && selfContact.passed,
      selfContact,
      sha256: report.sha256,
      samples: report.sampleCount,
      source: worst('source'),
      delivered: worst('delivered'),
      geometry: report.results,
      ...(holds.length && {
        slips: stances.flatMap(({ object, hold }, stance) => {
          const pin = report.contacts.find(
            (c) =>
              c.object === object &&
              c.start === hold.start &&
              c.end === hold.end &&
              !c.minRiseMm &&
              (!c.source.passed || c.sourceAtSample?.passed === false),
          )
          return pin
            ? [
                {
                  object,
                  stance,
                  sample: pin.source.passed ? pin.sourceAtSample!.sample : pin.source.worstTime,
                },
              ]
            : []
        }),
      }),
      firstFailure: report.contacts.find((c) => !c.passed) ?? null,
      ...(moving && { swings: report.contacts.filter((c) => c.minRiseMm) }),
    }
  }
  const before = await check(frame)
  if (before.passed) return { status: 'stable' as const, before, fits, changes: null }
  let candidate = frame
  let after = before
  for (let attempt = 0; attempt < 8; attempt++) {
    let changed = false
    for (const { stance, sample } of after.slips ?? []) {
      const { object, followers, pose, hold } = stances[stance]
      const authoredTimes = repairHold(
        changes.animation!,
        frame,
        [object, ...followers],
        pose,
        hold,
        sample,
      )
      if (!authoredTimes.length) continue
      changed = true
      repairs.push({ object, hold, sample, authoredTimes })
      skinTimes.add(sample)
      for (const t of authoredTimes) skinTimes.add(playbackTime(animation!, t))
    }
    if (!changed && (attempt > 0 || holds.length === groups.length)) break
    candidate = evaluate(patch(scene, changes))
    after = await check(candidate)
    if (after.passed || !after.slips?.length) break
  }
  if (!after.passed) return { status: 'failed' as const, before, after, fits, repairs, changes: null }
  if (skinTimes.size > 600) throw Error('Choose at most 600 skin samples including repairs')
  const times = [...skinTimes].sort((a, b) => a - b)
  for (const name of objects) {
    const audit = await auditSkin(candidate, { name, times, selfContact: true }, module)
    const result = audit.results[0]
    if (result.nonpositive || result.selfContact?.failedSamples)
      return { status: 'deformation' as const, name, result, before, after, fits, changes: null }
  }
  return {
    status: 'corrected' as const,
    before,
    after,
    fits,
    ...(repairs.length && { repairs }),
    changes,
  }
}
