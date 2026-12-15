import { Matrix4, Vector3 } from 'three'
import { z } from 'zod'
import { id } from '../id.js'
import { poseSampler } from '../animated-pose.js'
import { boundsReader } from '../world-geometry.js'
import { castFields } from '../physics/query.js'
import { beamSchema, type RayQuery } from '../physics/rays.js'
import { wheelVisuals } from '../physics/vehicle.js'
import type { Frame, Scene } from '../types.js'
import type { expandedParts } from './prefabs.js'

const partBeam = z.strictObject({
  part: id.describe('Trace the center line of this rigid visual part along its local bounds.'),
  axis: z.enum(['x', 'y', 'z']).describe('From minimum to maximum on this local axis.'),
  layers: castFields.layers,
  exclude: castFields.exclude,
  includeSensors: castFields.includeSensors,
})
export const beamQuery = z.union([beamSchema, partBeam])

export function beamResolver(
  frame: Frame,
  physics: NonNullable<Scene['physics']>,
  layout: ReturnType<typeof expandedParts>,
) {
  const { bodies } = physics
  const compile = poseSampler(frame.scene, new Set(Object.keys(bodies)), layout)
  const special = new Set(wheelVisuals(bodies).keys())
  for (const spring of Object.values(physics.springs ?? {}))
    if (spring.visual) special.add(spring.visual)
  const bounds = boundsReader()
  function box(name: string) {
    const object = frame.model.objects[name]
    return bounds(frame.model.meshes[object.mesh])
      .clone()
      .applyMatrix4(new Matrix4().makeScale(...layout.parts[name].dimensions))
  }
  return ({ part, axis, ...filters }: z.output<typeof partBeam>): RayQuery => {
    if (!Object.hasOwn(layout.parts, part) || !Object.hasOwn(frame.model.objects, part))
      throw Error('Unknown beam part ' + part)
    if (special.has(part) || physics.cloth?.[part] || frame.scene.fibers?.[part])
      throw Error('Beam requires a rigid part: ' + part)
    const self = Object.hasOwn(bodies, part)
    const pose = self ? undefined : compile(part)
    if (pose?.driven) throw Error('Attach animated beam to a kinematic body: ' + part)
    const from = self ? part : pose?.root
    const local = box(part)
    const i = 'xyz'.indexOf(axis)
    const origin = local.getCenter(new Vector3()).setComponent(i, local.min.getComponent(i))
    const direction = new Vector3().setComponent(i, 1)
    if (pose) {
      const transform = pose.at(0)
      origin.applyMatrix4(transform)
      direction.transformDirection(transform)
    }
    // Mounted queries start at the fitted collider center. Child transforms
    // are authored relative to the parent origin in unscaled millimeters.
    if (from) origin.sub(box(from).getCenter(new Vector3()))
    return beamSchema.parse({
      ...filters,
      ...(from ? { from, space: 'local' } : {}),
      origin: origin.toArray(),
      direction: direction.toArray(),
      maxDistance: local.getSize(new Vector3()).getComponent(i),
    })
  }
}
