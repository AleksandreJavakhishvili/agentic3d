import { evaluate } from '../src/sdk.js'
import { crossingScene } from '../examples/fiber-crossing.js'

// Two straight 5 mm links, independent of the procedural groom.
export function single(...args: Parameters<typeof crossingScene>) {
  return straight(evaluate(crossingScene(...args)))
}
export function straight(frame: ReturnType<typeof evaluate>) {
  const ring = (z: number) => [1, 0, z, -0.5, 1, z, -0.5, -1, z]
  frame.model.meshes[frame.model.objects.brush.mesh].positions = [...ring(0), ...ring(5), 0, 0, 10]
  return frame
}
