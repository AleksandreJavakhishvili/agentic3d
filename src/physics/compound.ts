import { poseSampler } from '../animated-pose.js'
import { expandedParts } from '../game/prefabs.js'
import type { Scene } from '../types.js'
import type { PhysicsInput } from '../physics.js'

type Physics = NonNullable<Scene['physics']>

// Both backends use the same fitted geometry as standalone bodies. The
// child IDs are internal solver handles. Public controls address the root.
export function expandCompounds(scene: Scene, physics: Physics, ids: Set<string>) {
  const { bodies } = physics
  const owners = new Map<string, string>()
  const roots = Object.entries(bodies).filter(([, b]) => b.type !== 'dynamic' && b.compound)
  if (!roots.length) return owners
  const layout = expandedParts(scene)
  const sample = poseSampler(scene, ids, layout)
  for (const [name, body] of roots) {
    if (body.type === 'dynamic' || !body.compound) continue
    if (body.type === 'kinematic' && body.walk)
      throw Error('Walking requires a single collider: ' + name)
    for (const [child, shape] of Object.entries(body.compound)) {
      if (
        !Object.hasOwn(layout.parts, child) ||
        Object.hasOwn(bodies, child) ||
        physics.cloth?.[child] ||
        scene.fibers?.[child]
      )
        throw Error('Compound requires an unused rigid child: ' + child)
      const pose = sample(child)
      if (pose.root !== name || pose.driven)
        throw Error('Compound requires a rigid descendant of ' + name + ': ' + child)
      owners.set(child, name)
      bodies[child] = { ...body, shape, compound: undefined }
    }
  }
  for (const config of [
    ...Object.values(physics.joints ?? {}),
    ...Object.values(physics.springs ?? {}),
  ]) {
    if (owners.has(config.a) || owners.has(config.b))
      throw Error('Connect joints and springs to the compound root')
  }
  return owners
}

export function colliderGroups(instances: PhysicsInput['instances']) {
  const groups = new Map<string, number[]>()
  instances.forEach(({ owner }, i) => {
    const list = groups.get(owner)
    if (list) list.push(i)
    else groups.set(owner, [i])
  })
  return groups
}
