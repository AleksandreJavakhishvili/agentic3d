import base from '../examples/rebound.json' with { type: 'json' }
import { seededRandom } from '../src/random.js'
import { sceneSchema } from '../src/schema.js'
import { ballisticSchema } from '../src/physics/ballistic.js'
import { tuneBallistic } from '../src/physics/tune-ballistic.js'

const families = [
  'flight',
  'rebound',
  'sphere-slide',
  'cylinder-slide',
  'sphere-slope',
  'cylinder-slope',
] as const

// Address cases independently so a shard or replay uses exactly the same inputs.
export function trajectoryCase(seed: number, index: number, compare = false, pairs = false) {
  const family = families[index % families.length]
  const random = seededRandom((seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0)
  const between = (lo: number, hi: number) => lo + (hi - lo) * random()
  const cylinder = family.startsWith('cylinder')
  const shape = cylinder ? 'cylinder' : 'sphere'
  const slope = family.endsWith('slope')
  const rolling = slope || family.endsWith('slide')
  const dt = 1 / [60, 100, 120, 240][Math.floor(random() * 4)]
  const steps = 48
  const duration = steps * dt
  const radiusMm = between(2, 15)
  const g = between(100, 1200)
  const alternatives = [
    { backend: 'native' as const, contactTiming: 'entry' as const, substeps: 4 },
    ...(compare
      ? [1, 4].map((substeps) => ({ backend: 'rapier' as const, contactTiming: null, substeps }))
      : []),
  ]
  if (pairs) {
    const family = ['central', 'oblique', 'miss', 'fast'][index % 4]
    const peerRadius = between(2, 15)
    const contactDistanceMm = radiusMm + peerRadius
    const offset =
      contactDistanceMm *
      (family === 'miss' ? between(1.05, 1.5) : family === 'central' ? 0 : between(0.1, 0.92))
    const phi = between(0, 2 * Math.PI)
    const restitution = between(0.2, 1)
    const speed = family === 'fast' ? (3 * contactDistanceMm) / dt : between(100, 600)
    const separation = contactDistanceMm + duration * speed * between(0.2, 0.55)
    const drift = [between(-30, 30), between(-30, 30), between(-30, 30)]
    const names = ['left', 'right']
    const parts = Object.fromEntries(
      names.map((name, i) => [
        name,
        {
          ...base.parts.marble,
          dimensions: Array(3).fill(2 * (i ? peerRadius : radiusMm)),
          position: i
            ? [separation / 2, offset * Math.cos(phi), offset * Math.sin(phi)]
            : [-separation / 2, 0, 0],
        },
      ]),
    )
    const bodies = Object.fromEntries(
      names.map((name, i) => [
        name,
        {
          ...base.physics.bodies.marble,
          restitution,
          mass: between(0.05, 5),
          velocity: [drift[0] + ((i ? -1 : 1) * speed) / 2, ...drift.slice(1)],
        },
      ]),
    )
    const scene = sceneSchema.parse({
      ...base,
      game: undefined,
      parts,
      physics: { ...base.physics, dt, gravity: [0, 0, -g], bodies },
    })
    const watches = names.map((body, i) =>
      ballisticSchema.parse({
        body,
        toleranceMm: 1e-5,
        pair: { other: names[1 - i], contactDistanceMm, restitution, toleranceMmS: 1e-5 },
      }),
    )
    return { family, scene, request: { steps, watches, alternatives } }
  }
  const tilted = slope || family === 'rebound'
  const degrees = tilted ? between(-24, 24) : 0
  const angle = (degrees * Math.PI) / 180
  const normal = [Math.sin(angle), 0, Math.cos(angle)]
  // Tilt the complete rebound experiment so gravity stays normal to the plane.
  const gravity = family === 'rebound' ? normal.map((x) => -g * x) : [0, 0, -g]
  const friction = rolling ? between(0.2, 0.8) : 0
  const restitution = family === 'rebound' ? between(0.55, 1) : 0
  // First impact falls within the run. Keep flight entirely above the surface.
  const fallTime = duration * (family === 'flight' ? 1.2 : between(0.37, 0.75))
  const height = radiusMm + (rolling ? 0 : (g * fallTime ** 2) / 2)
  const speed = slope
    ? 0
    : rolling
      ? (random() < 0.5 ? -1 : 1) * between(0.05, 0.95) * duration * g * friction * (cylinder ? 3 : 3.5)
      : between(-80, 80)
  const scene = sceneSchema.parse({
    ...base,
    game: undefined,
    parts: {
      tray: {
        ...base.parts.tray,
        dimensions: [6000, 200, 6],
        rotation: [0, degrees, 0],
        position: normal.map((x) => -3 * x),
      },
      marble: {
        ...base.parts.marble,
        shape,
        dimensions: [2 * radiusMm, 2 * radiusMm, 2 * radiusMm],
        rotation: [cylinder ? -90 : 0, 0, 0],
        position: normal.map((x) => height * x),
      },
    },
    physics: {
      ...base.physics,
      dt,
      gravity,
      bodies: {
        tray: { ...base.physics.bodies.tray, friction, restitution },
        marble: {
          ...base.physics.bodies.marble,
          shape,
          mass: between(0.01, 5),
          velocity: [speed * Math.cos(angle), 0, -speed * Math.sin(angle)],
          friction,
          restitution,
        },
      },
    },
  })
  const watch = ballisticSchema.parse({
    body: 'marble',
    toleranceMm: 1e-5,
    ...(rolling
      ? { rolling: { normal, radiusMm, friction, toleranceMmS: 1e-5, toleranceRadS: 1e-5 } }
      : family === 'rebound'
        ? { plane: { normal, centerOffsetMm: radiusMm, restitution } }
        : {}),
  })
  return { family, scene, request: { steps, watches: [watch], alternatives } }
}

export async function sweep(
  seed: number,
  start: number,
  count: number,
  compare: boolean,
  pairs = false,
) {
  const groups: Record<
    string,
    {
      runs: number
      failed: number
      errors: number
      medianMm: number
      p95Mm: number
      maxMm: number
      maxMmS: number
      maxRadS: number
      worstIndex: number | null
      worstRatio: number
    }
  > = {}
  const failures = []
  const distances: Record<string, number[]> = {}
  for (let index = start; index < start + count; index++) {
    const { family, scene, request } = trajectoryCase(seed, index, compare, pairs)
    try {
      const { trials, selected } = await tuneBallistic(scene, request)
      for (const trial of trials) {
        const key = [family, trial.backend, trial.substeps].join('/')
        const group = (groups[key] ??= {
          runs: 0,
          failed: 0,
          errors: 0,
          medianMm: 0,
          p95Mm: 0,
          maxMm: 0,
          maxMmS: 0,
          maxRadS: 0,
          worstIndex: null,
          worstRatio: 0,
        })
        group.runs++
        if (!trial.passed) {
          group.failed++
          if (trial.error) group.errors++
          const check = trial.checks
            .filter((c) => c.firstMismatch)
            .sort((a, b) => a.firstMismatch!.tick - b.firstMismatch!.tick)[0]
          failures.push({
            index,
            key,
            selected,
            body: check?.body,
            first: check?.firstMismatch,
            error: trial.error,
          })
        }
        if (!trial.checks.length) continue
        const mm = Math.max(...trial.checks.map((c) => c.peak.errorMm))
        const speed = Math.max(
          ...trial.checks.map((c) => (c.rolling ?? c.pair)?.peakVelocity.velocity?.errorMmS ?? 0),
        )
        const spin = Math.max(...trial.checks.map((c) => c.rolling?.peakSpin.spin?.errorRadS ?? 0))
        ;(distances[key] ??= []).push(mm)
        group.maxMm = Math.max(group.maxMm, mm)
        group.maxMmS = Math.max(group.maxMmS, speed)
        group.maxRadS = Math.max(group.maxRadS, spin)
        const [watch] = request.watches
        const ratio = Math.max(
          mm / watch.toleranceMm,
          speed / ((watch.rolling ?? watch.pair)?.toleranceMmS ?? 1),
          spin / (watch.rolling?.toleranceRadS ?? 1),
        )
        if (group.worstIndex === null || ratio > group.worstRatio) {
          group.worstIndex = index
          group.worstRatio = ratio
        }
      }
    } catch (error) {
      failures.push({ index, key: family, error: String(error) })
    }
  }
  for (const [key, values] of Object.entries(distances)) {
    values.sort((a, b) => a - b)
    const group = groups[key]
    group.medianMm = values[Math.ceil(values.length * 0.5) - 1]
    group.p95Mm = values[Math.ceil(values.length * 0.95) - 1]
  }
  return { seed, start, count, compare, pairs, groups, failures }
}
