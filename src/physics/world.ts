import type { Loads } from './forces.js'
import type { Body } from './native.js'
import type { Vector3 } from 'three'
import { packInertia } from './motion.js'
import { fixedBatch, variableBatch } from './rigid-runtime.js'

// Shared with portable/rigid/src/world/packet.rs. Host state is authoritative
// at interval boundaries, including resets, layer edits and scripted impulses.
export const intervalLayout = { header: 24, stride: 30 } as const
const { header, stride } = intervalLayout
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
  source: Body[],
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
      ({ instance: i }) =>
        i.drive || i.assembly || i.contactMesh || i.owner !== i.name || i.config.restitutionCurve,
    )
  )
    return
  // Loads use authoring order. Contact packets put fixed bodies first.
  const indices = new Map(source.map((b, i) => [b, i]))
  const loadIndex = bodies.map((b) => indices.get(b)!)
  const output = header + n * stride
  const kernel = variableBatch('world_v3')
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
    if (config.type === 'dynamic' && config.rotationAxis)
      p[at + 22] = { x: 1, y: 2, z: 3, locked: 4 }[config.rotationAxis]
  })
  return (pushed: ReadonlySet<Body>, external?: Loads) => {
    const p = kernel.packet
    p[22] = Number(!!external?.size)
    p[23] = pushed.size ? resting.size : 0
    if (p[23]) {
      let at = output
      for (const [key, [, , mu]] of resting) {
        p[at++] = key
        p[at++] = mu
      }
    }
    for (let i = 0; i < n; i++) {
      const b = bodies[i],
        at = header + i * stride
      if (!b.enabled) return false
      p[at + 8] = b.groups
      if (p[23]) p[at + 29] = Number(pushed.has(b))
      b.position.toArray(p, at + 9)
      b.orientation.toArray(p, at + 12)
      b.velocity.toArray(p, at + 16)
      b.spin.toArray(p, at + 19)
      if (external?.size) {
        const load = external.get(loadIndex[i])
        if (load) {
          load.force.toArray(p, at + 23)
          load.moment.toArray(p, at + 26)
        } else p.fill(0, at + 23, at + 29)
      }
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

// Impulses are synchronous. Observers may read velocity before step().
let impulseKernel: ReturnType<typeof fixedBatch> | undefined
export function applyImpulse(b: Body, delta: number[], point?: Vector3, moment?: Vector3) {
  const kernel = (impulseKernel ??= fixedBatch('impulse_v1', 42))
  const p = kernel.packet
  packInertia(b, p, 0)
  p[22] = b.invMass
  b.orientation.toArray(p, 23)
  b.velocity.toArray(p, 27)
  b.spin.toArray(p, 30)
  p.set(delta, 33)
  p.fill(0, 36)
  moment?.toArray(p, 36)
  if (point) point.clone().sub(b.position).toArray(p, 39)
  if (kernel.run() !== 0) throw Error('Invalid rigid impulse')
  b.velocity.fromArray(kernel.packet, 27)
  b.spin.fromArray(kernel.packet, 30)
}
