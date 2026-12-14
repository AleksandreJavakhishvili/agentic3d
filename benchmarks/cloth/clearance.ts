import { Triangle, Vector3 } from 'three'
import { motionFrames } from '../../src/motion.js'
import { worldMesh } from '../../src/world-geometry.js'
import type { Scene } from '../../src/types.js'

// Independent surface check. Vertical height alone misses contact with
// adjacent sloping triangles when the load settles off the lowest vertex.
export async function clearance(scene: Scene) {
  const radius = Math.max(...scene.parts!.marble.dimensions) / 2
  const tri = new Triangle(),
    pt = new Vector3(),
    center = new Vector3()
  let minimumMm = Infinity,
    finalMm = Infinity,
    minimumTick = 0,
    tick = 0
  const times = Array.from({ length: 241 }, (_, i) => i * scene.physics!.dt)
  for await (const { model } of motionFrames(scene, times)) {
    const { points, indices } = worldMesh(model, 'net')
    center.fromArray(model.objects.marble.matrix, 12)
    finalMm = Infinity
    for (let i = 0; i < indices.length; i += 3) {
      tri.set(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]])
      finalMm = Math.min(finalMm, tri.closestPointToPoint(center, pt).distanceTo(center) - radius)
    }
    if (finalMm < minimumMm) {
      minimumMm = finalMm
      minimumTick = tick
    }
    tick++
  }
  return { minimumMm, minimumTick, finalMm }
}
