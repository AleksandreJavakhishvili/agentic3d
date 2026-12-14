import { impactChain } from '../examples/impact-chain.js'
import { simulate } from '../src/physics.js'

export async function* chainImpacts() {
  for (const count of [16, 128, 512])
    for (const spin of [0, 12, 900]) {
      const { frame, keys } = impactChain(count, 0.5, spin)
      const run = await simulate(frame, 3, 3, {
        stop: { kind: 'violation' },
        observe: keys,
        profile: true,
      })
      yield { count, spin, keys, run, end: run.frames.at(-1)!.motion! }
    }
}
