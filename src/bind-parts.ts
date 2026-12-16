import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { poseSampler } from './animated-pose.js'
import { id } from './id.js'
import { captureVertices, vertexDrift } from './mesh-packet.js'
import { rotationDegrees } from './pose.js'
import { evaluate, patch } from './scene.js'
import type { Frame } from './types.js'

const schema = z.strictObject({
  parent: id.nullable().describe('New authored parent or null to detach into world space.'),
  children: z
    .array(id)
    .min(1)
    .max(256)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose distinct children'),
})
export const bindPartsShape = schema.shape

// Read every old transform before changing the tree, including when the
// selection contains both an ancestor and one of its descendants.
export function bindParts(frame: Frame, input: z.input<typeof schema>, module?: WebAssembly.Module) {
  const { parent, children } = schema.parse(input)
  const { scene, model } = frame
  for (const name of parent ? [...children, parent] : children)
    if (!Object.hasOwn(scene.parts ?? {}, name)) throw Error('Missing authored part: ' + name)
  const selected = new Set(children)
  for (let name = parent; name; name = scene.parts![name].parent ?? null)
    if (selected.has(name)) throw Error('Parent cycle at ' + name)
  for (const { target } of scene.animation?.tracks ?? []) {
    const [group, name] = target.split('.')
    if (group === 'parts' && selected.has(name)) throw Error('Cannot rebind keyed part: ' + name)
  }
  const pose = poseSampler({ ...scene, animation: undefined }, new Set())
  const inverse = parent ? pose(parent).at(0).clone().invert() : new Matrix4()
  const parts = Object.fromEntries(
    children.map((name) => {
      const local = pose(name).at(0).clone().premultiply(inverse)
      return [
        name,
        {
          parent,
          position: new Vector3().setFromMatrixPosition(local).toArray(),
          rotation: rotationDegrees(local),
        },
      ] as const
    }),
  )
  const changes = { parts }
  const reference = captureVertices(model, children, module)
  const after = evaluate(patch(scene, changes))
  const driftMm = vertexDrift(after.model, children, reference, module)
  if (!(driftMm <= 1e-6)) throw Error('Binding changed rest geometry by ' + driftMm + ' mm')
  return { changes, driftMm }
}
