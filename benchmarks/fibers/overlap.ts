import { readFile } from 'node:fs/promises'
import { brushScene } from '../../examples/brush.js'
import { evaluate, openPhysics, sceneSchema } from '../../src/sdk.js'

// Opt into contact for all simulated layers without editing the source.
const grouped = process.argv.includes('--group')
const [path, steps = '1'] = process.argv.slice(2).filter((arg) => arg !== '--group')
const ticks = Number(steps)
if (!Number.isSafeInteger(ticks) || ticks < 1) throw Error('Expected positive tick count')
const scene =
  path && path !== '-' ? sceneSchema.parse(JSON.parse(await readFile(path, 'utf8'))) : brushScene()
const layers = Object.values(scene.fibers ?? {}).flatMap((layer) =>
  layer.dynamics ? [layer.dynamics] : [],
)
if (!layers.length) throw Error('Expected at least one simulated fiber layer')
for (const collisionIterations of [4, 12]) {
  for (const dynamics of layers) {
    dynamics.selfCollision = true
    dynamics.collisionIterations = collisionIterations
    if (grouped) dynamics.collisionGroup = 'combined'
  }
  const world = await openPhysics(evaluate(scene))
  try {
    const start = performance.now()
    for (let tick = 0; tick <= ticks; tick++) {
      if (tick) world.step()
      if (tick !== 0 && tick !== 1 && tick !== ticks) continue
      const states = Object.entries(world.strandState())
      const [layer, worst] = states.reduce((a, b) =>
        a[1].maxSquaredDeficitMm2! >= b[1].maxSquaredDeficitMm2! ? a : b,
      )
      // Each cross-layer link pair belongs to both summaries.
      const crossLayerLinks = states.reduce((sum, [, s]) => sum + s.crossLayerLinks!, 0) / 2
      console.log(
        JSON.stringify({
          collisionIterations,
          tick,
          crossLayerLinks,
          overlappingLinks:
            states.reduce((sum, [, s]) => sum + s.overlappingLinks!, 0) - crossLayerLinks,
          layer,
          maxSquaredDeficitMm2: worst.maxSquaredDeficitMm2,
          worstOverlap: worst.worstOverlap,
          elapsedMs: Math.round(performance.now() - start),
        }),
      )
    }
  } finally {
    world.free()
  }
}
