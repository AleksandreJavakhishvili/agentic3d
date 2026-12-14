import { pairedBrush } from '../../examples/paired-brush.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

// Count one side of the shared contacts over a full outward and return pass.
for (const passes of [0, 4, 8, 12, 16, 32]) {
  const scene = pairedBrush(process.argv.includes('--rapier') ? 'rapier' : 'native')
  if (passes) {
    scene.fibers!.coarse.dynamics!.ccd = true
    for (const layer of Object.values(scene.fibers!)) layer.dynamics!.collisionIterations = passes
  }
  const w = await openPhysics(evaluate(scene))
  try {
    let limits = 0,
      corrections = 0,
      worstMm2 = 0,
      maxTipMm = 0
    const start = performance.now()
    for (let t = 1; t <= 120; t++) {
      w.step()
      const { coarse } = w.strandState('coarse')
      limits += coarse.sweepLimitHits ?? 0
      corrections += coarse.sweptCorrections ?? 0
      worstMm2 = Math.max(worstMm2, coarse.maxSquaredDeficitMm2!)
      maxTipMm = Math.max(maxTipMm, coarse.maxTipDisplacementMm)
    }
    console.log(
      JSON.stringify({
        ccd: !!passes,
        passes: passes || 4,
        corrections,
        limits,
        worstMm2,
        maxTipMm,
        ms: Math.round(performance.now() - start),
      }),
    )
  } finally {
    w.free()
  }
}
