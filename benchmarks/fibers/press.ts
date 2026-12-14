import { Box3, Matrix4, Triangle, Vector3 } from 'three'
import { pressScene } from '../../examples/press.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

// Check the rendered triangles with an independent separating axis test.
// All strands in this fixture attach to the stationary pad. Transform the
// moving box into fiber coordinates instead of transforming every vertex.
const ccd = process.argv.includes('--ccd')
for (const backend of ['native', 'rapier'] as const) {
  const scene = pressScene(true, backend)
  if (ccd && 'dynamics' in scene.fibers.brush) Object.assign(scene.fibers.brush.dynamics!, { ccd: true })
  const frame = evaluate(scene)
  const w = await openPhysics(frame)
  try {
    const inverse = new Matrix4().fromArray(frame.model.objects.brush.matrix).invert()
    const center = new Vector3()
    const dimensions = new Vector3().fromArray(w.colliderDimensions('shoe')).addScalar(-2e-6)
    const box = new Box3(),
      triangle = new Triangle()
    let maxBracket = 0,
      swept = 0,
      unresolved = 0,
      first = 0,
      maxDepth = 0,
      intersections = 0,
      tests = 0,
      peakTriangles = 0,
      peakTick = 0
    const rest = w.strandGeometry('brush')
    let control = 0
    const start = performance.now()
    for (let tick = 1; tick <= 240; tick++) {
      w.step()
      const s = w.strandState('brush').brush.solidContact!
      if (s.firstSweep)
        maxBracket = Math.max(maxBracket, s.firstSweep.fraction - s.firstSweep.lowerFraction)
      swept += s.sweptCorrections ?? 0
      unresolved += s.sweepLimitHits ?? 0
      if (s.corrections && !first) first = tick
      maxDepth = Math.max(maxDepth, s.residual?.depthMm ?? 0)
      center.fromArray(w.motion('shoe').centerMm).applyMatrix4(inverse)
      box.setFromCenterAndSize(center, dimensions)
      const mesh = w.strandGeometry('brush')
      const count = intersectionsWithBox(mesh)
      // The uncompressed rest mesh must intersect the lowered plate.
      if (tick === 120) control = intersectionsWithBox(rest)
      tests += mesh.indices.length / 3
      intersections += count
      if (count > peakTriangles) {
        peakTriangles = count
        peakTick = tick
      }
    }
    function intersectionsWithBox({ positions, indices }: typeof rest) {
      let count = 0
      for (let i = 0; i < indices.length; i += 3) {
        triangle.a.fromArray(positions, 3 * indices[i])
        triangle.b.fromArray(positions, 3 * indices[i + 1])
        triangle.c.fromArray(positions, 3 * indices[i + 2])
        if (box.intersectsTriangle(triangle)) count++
      }
      return count
    }
    if (
      !first ||
      !control ||
      intersections ||
      maxDepth > 1e-6 ||
      (ccd && (!swept || unresolved || maxBracket > 2 ** -25))
    )
      process.exitCode = 1
    console.log({
      backend,
      first,
      swept,
      unresolved,
      maxBracket,
      maxDepth,
      tests,
      control,
      intersections,
      peakTriangles,
      peakTick,
      ms: performance.now() - start,
    })
  } finally {
    w.free()
  }
}
