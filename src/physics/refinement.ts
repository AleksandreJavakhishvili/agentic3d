import { z } from 'zod'
import { crossingFields, type JointThreshold, type Crossing } from './joint-crossing.js'
import { Quaternion } from 'three'
import { expandedPhysics } from '../game/prefabs.js'
import { openPhysics, type PhysicsWorld } from '../physics.js'
import type { Frame } from '../types.js'

type Peak = { delta: number; tick: number; name: string; node?: number; point?: 'joint' | 'tip' }
function comparison(coarse: number, fine: number) {
  return {
    coarse,
    fine,
    peaks: {} as Partial<
      Record<'centerMm' | 'orientationRad' | 'velocityMmS' | 'spinRadS' | 'fiberMm' | 'clothMm', Peak>
    >,
    contactMismatchTicks: 0,
    firstContactMismatch: null as null | { tick: number; pair: string[]; presentAt: number },
  }
}

function distance(a: ArrayLike<number>, b: ArrayLike<number>, i = 0) {
  return Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2])
}

type Window = { substeps: number; start: number; end: number }

// Work in tick units until the final conversion so adjacent sample windows
// keep a shared boundary. The first tick starts at time zero.
function crossingWindow(hit: Crossing, tick: number, substeps: number): Window {
  const offset = tick - 1
  return {
    substeps,
    start: offset + (hit.fromFraction ?? (hit.substep ? (hit.substep - 1) / substeps : 0)),
    end: offset + (hit.fraction ?? (hit.substep ? hit.substep / substeps : 1)),
  }
}

function timing(windows: Window[], dt: number) {
  if (windows.length < 2) return null
  const earliestEnd = windows.reduce((a, b) => (a.end <= b.end ? a : b))
  const latestStart = windows.reduce((a, b) => (a.start >= b.start ? a : b))
  // A broad interval can contain all the others. Its two endpoints
  // cannot both be the first crossing for the same resolution.
  let maxSpread = 0
  for (const a of windows)
    for (const b of windows) if (a !== b) maxSpread = Math.max(maxSpread, a.end - b.start)
  const seconds = ({ substeps, start, end }: Window) => ({
    substeps,
    fromSeconds: start * dt,
    toSeconds: end * dt,
  })
  return {
    windows: windows.map(seconds),
    minSpreadSeconds: Math.max(0, latestStart.start - earliestEnd.end) * dt,
    maxSpreadSeconds: maxSpread * dt,
    ...(latestStart.start > earliestEnd.end && {
      separated: { earlierSubsteps: earliestEnd.substeps, laterSubsteps: latestStart.substeps },
    }),
  }
}

export const refinementWatches = z
  .array(z.strictObject(crossingFields))
  .min(1)
  .max(16)
  .describe(
    'Bound first crossing time differences and flag disjoint windows even on matching ticks. Use substep or solver sampling for brief motion.',
  )

// Keep event timing fixed. Only the integration interval within a tick changes.
export async function refinePhysics(frame: Frame, steps: number, watches?: readonly JointThreshold[]) {
  if (!Number.isSafeInteger(steps) || steps < 1) throw Error('Expected positive integer steps')
  const config = expandedPhysics(frame.scene)
  if (!config || !frame.scene.physics) throw Error('Scene has no physics')
  const dynamic = Object.keys(config.bodies).filter((name) => config.bodies[name].type === 'dynamic')
  const cloth = Object.keys(config.cloth ?? {})
  const fibers = Object.entries(frame.scene.fibers ?? {})
    .filter(([, f]) => f.dynamics)
    .map(([name]) => name)
  if (!dynamic.length && !cloth.length && !fibers.length) throw Error('No dynamic motion to compare')
  const levels = [1, 2, 4, 8]
  const comparisons = levels.slice(1).map((fine, i) => comparison(levels[i], fine))
  const jointWatches = watches && refinementWatches.parse(watches)
  const jointResults = jointWatches?.map((watch) => ({
    watch,
    levels: levels.map((substeps) => ({
      substeps,
      matchedTicks: 0,
      first: null as null | (Crossing & { tick: number }),
    })),
    mismatchTicks: 0,
    comparedTicks: 0,
    disjointTicks: 0,
    peakSeparation: null as null | (NonNullable<ReturnType<typeof timing>> & { tick: number }),
    firstMismatch: null as null | { tick: number; presentAt: number[] },
  }))
  const worlds: PhysicsWorld[] = []
  const relative = new Quaternion(),
    other = new Quaternion()
  try {
    for (const substeps of levels) {
      const scene = { ...frame.scene, physics: { ...frame.scene.physics, substeps } }
      worlds.push(await openPhysics({ ...frame, scene }, { jointWatches }))
    }
    const buffers = new Map(fibers.map((name) => [name, worlds.map((w) => w.strandPositions(name))]))
    for (let tick = 1; tick <= steps; tick++) {
      for (const world of worlds) world.step()
      jointResults?.forEach((result, index) => {
        const windows: Window[] = []
        worlds.forEach((world, i) => {
          const hit = world.jointCrossing(index)
          if (!hit) return
          const level = result.levels[i]
          level.matchedTicks++
          level.first ??= { tick, ...hit }
          windows.push(crossingWindow(hit, tick, level.substeps))
        })
        if (windows.length && windows.length !== worlds.length) {
          const presentAt = windows.map((w) => w.substeps)
          result.mismatchTicks++
          result.firstMismatch ??= { tick, presentAt }
        }
        const bounds = timing(windows, worlds[0].dt)
        if (!bounds) return
        result.comparedTicks++
        if (bounds.minSpreadSeconds > 0) {
          result.disjointTicks++
          if (!result.peakSeparation || bounds.minSpreadSeconds > result.peakSeparation.minSpreadSeconds)
            result.peakSeparation = { tick, ...bounds }
        }
      })
      for (const [name, positions] of buffers)
        worlds.forEach((w, i) => w.strandPositions(name, positions[i]))
      const contacts = worlds.map(
        (w) => new Set(w.contacts().map(([a, b]) => (a < b ? a + '\0' + b : b + '\0' + a))),
      )
      for (const name of cloth)
        if (config.cloth![name].selfCollision)
          worlds.forEach((w, i) => {
            if (w.selfContact(name)) contacts[i].add(name + '\0' + name)
          })
      for (const [i, row] of comparisons.entries()) {
        const a = worlds[i],
          b = worlds[i + 1]
        const update = (
          key: keyof typeof row.peaks,
          delta: number,
          name: string,
          node?: number,
          point?: Peak['point'],
        ) => {
          if (!Number.isFinite(delta))
            throw Error('Invalid ' + key + ' difference for ' + name + ' at tick ' + tick)
          if (delta > (row.peaks[key]?.delta ?? -1))
            row.peaks[key] = {
              delta,
              tick,
              name,
              ...(node === undefined ? {} : { node }),
              ...(point ? { point } : {}),
            }
        }
        const left = contacts[i],
          right = contacts[i + 1]
        const missing = Array.from(left).find((p) => !right.has(p))
        const mismatch = missing ?? Array.from(right).find((p) => !left.has(p))
        if (mismatch !== undefined) {
          row.contactMismatchTicks++
          row.firstContactMismatch ??= {
            tick,
            pair: mismatch.split('\0'),
            presentAt: missing === undefined ? row.fine : row.coarse,
          }
        }
        for (const name of dynamic) {
          const x = a.motion(name),
            y = b.motion(name)
          update('centerMm', distance(x.centerMm, y.centerMm), name)
          update('velocityMmS', distance(x.velocityMmS, y.velocityMmS), name)
          update('spinRadS', distance(x.spinRadS, y.spinRadS), name)
          relative.fromArray(x.orientation).conjugate().multiply(other.fromArray(y.orientation))
          update(
            'orientationRad',
            2 * Math.atan2(Math.hypot(relative.x, relative.y, relative.z), Math.abs(relative.w)),
            name,
          )
        }
        for (const name of cloth) {
          const x = a.clothPositions(name),
            y = b.clothPositions(name)
          for (let j = 0; j < x.length; j += 3) update('clothMm', distance(x, y, j), name, j / 3)
        }
        for (const [name, positions] of buffers) {
          const x = positions[i],
            y = positions[i + 1]
          for (let j = 0; j < x.length; j += 6) {
            update('fiberMm', distance(x, y, j), name, j / 6, 'joint')
            update('fiberMm', distance(x, y, j + 3), name, j / 6, 'tip')
          }
        }
      }
    }
    return {
      backend: worlds[0].backend,
      dt: worlds[0].dt,
      steps,
      configuredSubsteps: config.substeps ?? 1,
      comparisons,
      ...(jointResults && {
        jointResults: jointResults.map((result) => ({
          ...result,
          firstTiming: timing(
            result.levels.flatMap(({ first, substeps }) =>
              first ? [crossingWindow(first, first.tick, substeps)] : [],
            ),
            worlds[0].dt,
          ),
        })),
      }),
    }
  } finally {
    for (const world of worlds) world.free()
  }
}
