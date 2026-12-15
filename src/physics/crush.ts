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
