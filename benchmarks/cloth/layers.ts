import { layersScene } from '../../examples/layers.js'
import { surfaceGap } from '../../src/surface-gap.js'
import { motionFrames } from '../../src/motion.js'

export async function measureLayers() {
  const scene = layersScene()
  const dt = scene.physics!.dt
  const times = Array.from({ length: 241 }, (_, i) => i * dt)
  let minimumMm = Infinity,
    minimumTick = 0,
    tick = 0,
    finalMm = Infinity
  for await (const { model } of motionFrames(scene, times)) {
    finalMm = surfaceGap(model, 'net', 'swatch').distance
    if (finalMm < minimumMm) {
      minimumMm = finalMm
      minimumTick = tick
    }
    tick++
  }
  return { minimumMm, minimumTick, finalMm }
}
