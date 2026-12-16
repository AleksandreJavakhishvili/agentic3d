import type { Body } from './native.js'
import { variableBatch } from './rigid-runtime.js'

// Shared with portable/rigid/src/world/packet.rs. Host state is authoritative
// at interval boundaries, including resets, layer edits and scripted impulses.
const header = 22
const stride = 22
const sums = [
  'substeps',
  'sphereSplits',
  'boxSplits',
  'cylinderSplits',
  'directPasses',
  'sweepPasses',
  'pairChecks',
  'narrowPhaseTests',
  'velocityPasses',
  'velocityLimitHits',
  'normalBlocks',
  'frictionBlocks',
  'frictionBudgetHits',
] as const
type Stats = Record<(typeof sums)[number] | 'peakFactorEntries' | 'peakFrictionEntries', number>

export function rigidInterval(
  fixed: Body[],
  moving: Body[],
  dt: number,
  gravity: number[],
  entry: boolean,
  contacts: Map<number, [string, string]>,
  resting: Map<number, [Body, Body, number]>,
  stats: Stats,
) {
  const bodies = [...fixed, ...moving],
    n = bodies.length
  if (
    !moving.length ||
    n > 256 ||
    bodies.some(
      ({ instance: i, spinAxis }) =>
        i.drive ||
        i.assembly ||
        i.contactMesh ||
        i.owner !== i.name ||
        spinAxis ||
        i.config.restitutionCurve,
    )
  )
    return
  const output = header + n * stride
  const kernel = variableBatch('world_v1')
  kernel.resize(output + (3 * n * (n - 1)) / 2)
  kernel.packet.set([n, dt, Number(entry), ...gravity])
  bodies.forEach(({ instance: { config, half } }, i) => {
    const at = header + i * stride
    const p = kernel.packet
    p[at] = config.shape === 'box' ? 0 : config.shape === 'sphere' ? 1 : 2
    half.toArray(p, at + 1)
    p[at + 4] = config.type === 'dynamic' ? config.mass : 0
    p[at + 5] = Number(config.type === 'dynamic' && config.ccd)
    p[at + 6] = config.friction
    p[at + 7] = config.restitution
  })
  return () => {
    const p = kernel.packet
    for (let i = 0; i < n; i++) {
      const b = bodies[i],
        at = header + i * stride
      if (!b.enabled) return false
      p[at + 8] = b.groups
      b.position.toArray(p, at + 9)
      b.orientation.toArray(p, at + 12)
      b.velocity.toArray(p, at + 16)
      b.spin.toArray(p, at + 19)
    }
    const count = kernel.run()
    // A rejected packet leaves the host untouched. The detailed path
    // reports the specific invalid motion or convergence error.
    if (count < 0) return false
    const result = kernel.packet
    sums.forEach((key, i) => (stats[key] += result[i + 6]))
    stats.peakFactorEntries = Math.max(stats.peakFactorEntries, result[19])
    stats.peakFrictionEntries = Math.max(stats.peakFrictionEntries, result[20])
    for (let i = fixed.length; i < n; i++) {
      const b = bodies[i],
        at = header + i * stride
      b.position.fromArray(result, at + 9)
      b.orientation.fromArray(result, at + 12)
      b.inverse.copy(b.orientation).invert()
      b.velocity.fromArray(result, at + 16)
      b.spin.fromArray(result, at + 19)
    }
    for (let i = 0; i < count; i++) {
      const key = result[output + i]
      contacts.set(
        key,
        [bodies[Math.floor(key / n)].instance.name, bodies[key % n].instance.name].sort() as [
          string,
          string,
        ],
      )
    }
    resting.clear()
    for (let i = 0; i < result[21]; i++) {
      const at = output + count + i * 2,
        key = result[at]
      resting.set(key, [bodies[Math.floor(key / n)], bodies[key % n], result[at + 1]])
    }
    return true
  }
}
