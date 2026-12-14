// Compare the same freely coasting carriers with and without swept root impulses.
import { coastingBrush } from '../../examples/paired-brush.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

for (const backend of ['native', 'rapier'] as const) {
  for (const strandNodeMassKg of [undefined, 1e-6]) {
    const w = await openPhysics(evaluate(coastingBrush(backend, strandNodeMassKg)))
    try {
      let corrections = 0,
        limits = 0
      for (let tick = 0; tick < 40; tick++) {
        w.step()
        const { coarse } = w.strandState('coarse')
        corrections += coarse.sweptCorrections ?? 0
        limits += coarse.sweepLimitHits ?? 0
      }
      const lower = w.motion('lower'),
        upper = w.motion('upper')
      console.log(
        JSON.stringify({
          backend,
          strandNodeMassKg: strandNodeMassKg ?? null,
          corrections,
          limits,
          lowerVx: lower.velocityMmS[0],
          upperVx: upper.velocityMmS[0],
          lowerSpin: lower.spinRadS,
          upperSpin: upper.spinRadS,
        }),
      )
    } finally {
      w.free()
    }
  }
}
