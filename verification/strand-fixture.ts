import assert from 'node:assert/strict'
import { evaluate } from '../src/sdk.js'
import { pressScene } from '../examples/press.js'

// Two straight 5 mm links, independent of the procedural groom.
export function single(
  backend: 'native' | 'rapier',
  shape: string,
  position: number[],
  mass = false,
  velocity = [0, 0, -60],
  ccd = false,
) {
  const scene = pressScene(true, backend)
  const brush = scene.fibers.brush
  assert.ok('dynamics' in brush)
  const frame = evaluate({
    ...scene,
    animation: undefined,
    parts: {
      pad: { ...scene.parts.pad, position: [0, 0, 0] },
      shoe: { ...scene.parts.shoe, shape, dimensions: [2, 2, 2], position },
    },
    fibers: {
      brush: { ...scene.fibers.brush, count: 1, dynamics: { ...brush.dynamics, ccd } },
    },
    physics: {
      backend,
      dt: 1 / 120,
      gravity: [0, 0, 0],
      ...(mass ? { strandNodeMassKg: 1 } : {}),
      bodies: { shoe: { type: 'dynamic', shape, mass: 1, velocity } },
    },
  })
  return straight(frame)
}
export function straight(frame: ReturnType<typeof evaluate>) {
  const ring = (z: number) => [1, 0, z, -0.5, 1, z, -0.5, -1, z]
  frame.model.meshes[frame.model.objects.brush.mesh].positions = [...ring(0), ...ring(5), 0, 0, 10]
  return frame
}
