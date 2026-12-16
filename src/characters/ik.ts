import { fixedBatch } from '../physics/rigid-runtime.js'
import type { P } from './sculpt.js'

export type TwoBoneTarget = { root: P; target: P; pole: P; lengths: [number, number] }

// Both lengths and all points use the same units and coordinate system.
export function solveTwoBone(
  { root, target, pole, lengths }: TwoBoneTarget,
  module?: WebAssembly.Module,
): P {
  const batch = fixedBatch('two_bone_v1', 14, module)
  batch.packet.set([...root, ...target, ...pole, ...lengths])
  checkChain(batch.run())
  return [batch.packet[11], batch.packet[12], batch.packet[13]]
}
export function checkChain(code: number) {
  if (code === -2) throw Error('Target outside reachable range')
  if (code === -3) throw Error('Ambiguous bend. Move target off root and pole off the reach axis.')
  if (code === -4)
    throw Error('tipBlend must be shorter than the lower segment projected onto the bind bisector')
  if (code !== 0) throw Error('Invalid two-bone lengths or points')
}
