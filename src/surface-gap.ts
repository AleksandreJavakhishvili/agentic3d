import { meshPacket } from './mesh-packet.js'
import { shiftedPosition } from './world-geometry.js'
import { Vector3 } from 'three'
import { evaluate, patch } from './scene.js'
import type { Frame, Model, Scene } from './types.js'

export function surfaceGaps(
  model: Model,
  pairs: { first: string; second: string }[],
  module?: WebAssembly.Module,
) {
  const names = [...new Set(pairs.flatMap((p) => [p.first, p.second]))]
  for (const name of names)
    if (!Object.hasOwn(model.objects, name)) throw Error('Unknown object ' + name)
  const indices = pairs.flatMap(({ first, second }) => {
    if (first === second) throw Error('Choose two different objects')
    return [names.indexOf(first), names.indexOf(second)]
  })
  const task = meshPacket(model, names, {
    kernel: 'surface_gap_v1',
    module,
    prefix: [pairs.length],
    suffix: indices,
    minSize: pairs.length * 9,
  })
  if (task.run()) throw Error('No measurable surface or gap query exceeds mesh budget')
  return pairs.map((pair, i) => surfaceWitness(task.packet, 9 * i, pair))
}
export function surfaceWitness(
  out: ArrayLike<number>,
  j: number,
  { first, second }: { first: string; second: string },
) {
  const point = (j: number): [number, number, number] => [out[j], out[j + 1], out[j + 2]]

  return {
    distance: out[j],
    first: { name: first, triangle: out[j + 1], point: point(j + 3) },
    second: { name: second, triangle: out[j + 2], point: point(j + 6) },
  }
}
export function surfaceGap(model: Model, first: string, second: string) {
  return surfaceGaps(model, [{ first, second }])[0]
}

// The translation along a shortest segment can reduce an unsigned gap.
// Once surfaces meet, its direction no longer defines a way to separate them.
export function fitGap(
  frame: Frame,
  gap: ReturnType<typeof surfaceGap>,
  target: number,
  source: Scene,
  temporary?: Parameters<typeof patch>[1],
) {
  const { scene } = frame
  const first = gap.first.name,
    second = gap.second.name
  const part = scene.parts?.[first]
  if (!part) throw Error('The moving object must be an authored part')
  if (target >= gap.distance) throw Error('Target must be smaller than the current surface gap')
  for (let id = scene.parts?.[second]?.parent; id; id = scene.parts?.[id]?.parent)
    if (id === first) throw Error('The reference object would move with its parent')
  const delta = new Vector3().fromArray(gap.second.point).sub(new Vector3().fromArray(gap.first.point))
  delta.setLength(gap.distance - target)
  const position = shiftedPosition(frame, first, delta)
  const changes = {
    ...temporary,
    parts: { ...temporary?.parts, [first]: { ...temporary?.parts?.[first], position } },
  }
  const trial = evaluate(patch(source, changes))
  const verified = surfaceGap(trial.model, first, second)
  if (Math.abs(verified.distance - target) > 1e-7)
    throw Error('Could not verify the requested surface gap')
  return { changes, verified }
}
