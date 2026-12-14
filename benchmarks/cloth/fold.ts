import { foldScene } from '../../examples/fold.js'
import { evaluate, openPhysics } from '../../src/sdk.js'

// The base is a horizontal rectangle at Z=0. Every point of a triangle
// is a convex combination of its vertices, so the minimum vertex height
// bounds the entire flap's separation from the base plane.
export async function measureFold(enabled = true) {
  const scene = foldScene(enabled)
  const world = await openPhysics(evaluate(scene))
  try {
    const initial = world.clothPositions('ribbon')
    const flap = Array.from(initial.keys()).filter((i) => i % 3 === 2 && initial[i] === 8)
    let minimumMm = Infinity,
      minimumTick = 0,
      finalMm = Infinity,
      firstContact: number | undefined
    for (let tick = 0; tick <= 240; tick++) {
      if (tick) world.step()
      if (world.clothState().ribbon.selfContact) firstContact ??= tick
      const xyz = world.clothPositions('ribbon')
      finalMm = Math.min(...flap.map((i) => xyz[i]))
      if (finalMm < minimumMm) {
        minimumMm = finalMm
        minimumTick = tick
      }
    }
    return { minimumMm, minimumTick, finalMm, firstContact }
  } finally {
    world.free()
  }
}
