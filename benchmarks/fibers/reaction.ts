// Compare the same freely coasting carriers with and without swept root impulses.
import { pairedBrush } from '../../examples/paired-brush.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

for (const backend of ['native', 'rapier'] as const) {
  for (const strandNodeMassKg of [undefined, 1e-6]) {
    const scene = pairedBrush(backend)
    delete scene.animation
    scene.parts!.upper.position = [13, 0, 13]
    scene.fibers!.coarse.dynamics!.ccd = true
    scene.fibers!.coarse.dynamics!.relativeMass = 3
    const pad = (vx: number) => ({
      type: 'dynamic',
      shape: 'box',
      mass: 0.01,
      velocity: [vx, 0, 0],
      collidesWith: [],
    })
    const w = await openPhysics(
      evaluate({
        ...scene,
        physics: { ...scene.physics, strandNodeMassKg, bodies: { lower: pad(80), upper: pad(-80) } },
      }),
    )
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
