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

// Contacts arrive as one resultant per region per rigid step. All regions
// share one evolving surface, including where their footprints overlap.
export function crushBody<K extends string>(
  rest: Float32Array,
  specs: Record<K, ImpactRegion>,
  module?: WebAssembly.Module,
) {
  const ids = Object.keys(specs) as K[]
  if (!ids.length || ids.length > 256 || rest.length % 3)
    throw Error('Expected 1–256 regions and XYZ triples')
  const start = 22 + 18 * ids.length
  const batch = fixedBatch('crush_body_v1', start + rest.length, module)
  const current = Float64Array.from(rest)
  const depths = new Float64Array(ids.length)
  return {
    impact(motion: ImpactMotion, hits: Partial<Record<K, RegionHit>>) {
      for (const id of Object.keys(hits))
        if (!ids.includes(id as K)) throw Error('Unknown impact region ' + id)
      batch.packet.set([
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
        batch.packet.set(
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
      batch.packet.set(current, start)
      if (batch.run() !== ids.length) throw Error('Invalid impact motion or region')
      current.set(batch.packet.subarray(start))
      let work = 0
      const regions = Object.create(null) as Record<
        K,
        { depth: number; work: number; effectiveKg: number; closingMps: number }
      >
      ids.forEach((id, i) => {
        const at = 22 + i * 18
        depths[i] = batch.packet[at + 6]
        regions[id] = {
          depth: depths[i],
          work: batch.packet[at + 14],
          effectiveKg: batch.packet[at + 15],
          closingMps: batch.packet[at + 16],
        }
        work += regions[id].work
      })
      return { regions, work, positions: current.slice() }
    },
  }
}
