import { fixedBatch } from './rigid-runtime.js'
type XYZ = [number, number, number]
export type CrushZone = {
  yieldNewtons: number
  hardeningNPerM: number
  limitM: number
  radiusM: number
  fraction: number
}
// One reusable packet per deformable region. Rest coordinates never change.
export function crushZone(rest: Float32Array, spec: CrushZone, module?: WebAssembly.Module) {
  if (rest.length % 3) throw Error('Expected XYZ triples')
  const batch = fixedBatch('crush_v1', 15 + rest.length, module)
  const current = Float64Array.from(rest)
  let depth = 0
  return {
    impact(impulseNs: number, effectiveKg: number, contact: XYZ, inward: XYZ) {
      batch.packet.set([
        impulseNs,
        effectiveKg,
        spec.fraction,
        spec.yieldNewtons,
        spec.hardeningNPerM,
        spec.limitM,
        depth,
        spec.radiusM,
        ...contact,
        ...inward,
        0,
      ])
      batch.packet.set(current, 15)
      if (batch.run() !== rest.length / 3) throw Error('Invalid crush parameters')
      depth = batch.packet[6]
      current.set(batch.packet.subarray(15))
      return { depth, work: batch.packet[14], positions: current.slice() }
    },
  }
}

type Quaternion = [number, number, number, number]
export type ImpactMotion = {
  massKg: number
  localCenter: XYZ
  principalMoments: XYZ
  principalFrame: Quaternion
  rotation: Quaternion
  velocity: XYZ
  angularVelocity: XYZ
}
export type ImpactRegion = CrushZone & { inward: XYZ }
export type RegionHit = { impulseNs: number; contact: XYZ; radiusM?: number }

export type ImpactVelocity = Pick<ImpactMotion, 'velocity' | 'angularVelocity'>
export type ImpactContact<K extends string> = RegionHit & {
  region: K
  target?: {
    localArm: XYZ
    rotation: Quaternion
    before: ImpactVelocity
    after: ImpactVelocity
  }
}

// Resultant and individual-contact calls share the same evolving surface.
export function crushBody<K extends string>(
  rest: Float32Array,
  specs: Record<K, ImpactRegion>,
  module?: WebAssembly.Module,
) {
  const ids = Object.keys(specs) as K[]
  if (!ids.length || ids.length > 256 || rest.length % 3)
    throw Error('Expected 1–256 regions and XYZ triples')
  const start = 22 + 18 * ids.length
  const current = Float64Array.from(rest)
  const depths = new Float64Array(ids.length)
  let batch: ReturnType<typeof fixedBatch> | undefined
  let capacity = -1
  function solve(
    motion: ImpactMotion,
    hits: Partial<Record<K, RegionHit>>,
    measured?: { after: ImpactVelocity; contacts: readonly ImpactContact<K>[]; threshold: number },
  ) {
    for (const id of Object.keys(hits))
      if (!ids.includes(id as K)) throw Error('Unknown impact region ' + id)
    const count = measured?.contacts.length ?? 0
    if (count > 65536) throw Error('Too many contacts')
    const needed = measured ? Math.max(1, count) : 0
    if (!batch || capacity < needed || (!measured && capacity !== 0)) {
      const next = needed ? Math.max(16, 2 ** Math.ceil(Math.log2(needed))) : 0
      batch = fixedBatch('crush_body_v2', 9 + 24 * next + start + rest.length, module)
      capacity = next
    }
    const offset = 9 + 24 * capacity
    if (measured) {
      const { after, threshold, contacts } = measured
      batch.packet.set([...after.velocity, ...after.angularVelocity, threshold, count, capacity])
      for (const [i, c] of contacts.entries()) {
        const at = 9 + 24 * i
        batch.packet.set([ids.indexOf(c.region), c.impulseNs, ...c.contact], at)
        const t = c.target
        if (t)
          batch.packet.set(
            [
              ...t.localArm,
              ...t.rotation,
              ...t.before.velocity,
              ...t.before.angularVelocity,
              ...t.after.velocity,
              ...t.after.angularVelocity,
            ],
            at + 5,
          )
        else {
          batch.packet.fill(0, at + 5, at + 24)
          batch.packet[at + 11] = 1
        }
      }
    } else batch.packet.fill(0, 0, 9)
    let packet = batch.packet.subarray(offset)
    packet.set([
      ids.length,
      motion.massKg,
      ...motion.localCenter,
      ...motion.principalMoments,
      ...motion.principalFrame,
      ...motion.rotation,
      ...motion.velocity,
      ...motion.angularVelocity,
    ])
    ids.forEach((id, i) => {
      const hit = hits[id],
        s = specs[id]
      packet.set(
        [
          hit?.impulseNs ?? 0,
          0,
          s.fraction,
          s.yieldNewtons,
          s.hardeningNPerM,
          s.limitM,
          depths[i],
          hit?.radiusM ?? s.radiusM,
          ...(hit?.contact ?? [0, 0, 0]),
          ...s.inward,
          0,
          0,
          0,
          0,
        ],
        22 + i * 18,
      )
    })
    packet.set(current, start)
    if (batch.run() !== ids.length) throw Error('Invalid impact motion or region')
    packet = batch.packet.subarray(offset)
    current.set(packet.subarray(start))
    let work = 0
    const regions = Object.create(null) as Record<
      K,
      {
        depth: number
        work: number
        effectiveKg: number
        closingMps: number
        availableJ: number
        impulseNs: number
        contact: XYZ
      }
    >
    ids.forEach((id, i) => {
      const at = 22 + i * 18
      depths[i] = packet[at + 6]
      regions[id] = {
        depth: depths[i],
        availableJ: packet[at + 17],
        impulseNs: packet[at],
        contact: [packet[at + 8], packet[at + 9], packet[at + 10]],
        work: packet[at + 14],
        effectiveKg: packet[at + 15],
        closingMps: packet[at + 16],
      }
      work += regions[id].work
    })
    return { regions, work, positions: current.slice() }
  }
  return {
    impact: (motion: ImpactMotion, hits: Partial<Record<K, RegionHit>>) => solve(motion, hits),
    impactContacts(
      motion: ImpactMotion,
      after: ImpactVelocity,
      contacts: readonly ImpactContact<K>[],
      threshold = 0,
    ) {
      const overrides: Partial<Record<K, RegionHit>> = Object.create(null)
      for (const c of contacts) if (c.radiusM !== undefined) overrides[c.region] = c
      return solve(motion, overrides, { after, contacts, threshold })
    },
  }
}
