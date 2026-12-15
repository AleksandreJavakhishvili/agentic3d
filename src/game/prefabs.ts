import type { Scene } from '../types.js'

type Parts = NonNullable<Scene['parts']>
type Body = NonNullable<Scene['physics']>['bodies'][string]

function objectId(instance: string, local: string) {
  const name = instance + '_' + local
  if (name.length > 64) throw Error('Prefab object ID exceeds 64 characters: ' + name)
  return name
}

function* placements(scene: Scene) {
  for (const [prefix, instance] of Object.entries(scene.instances ?? {})) {
    const prefab = scene.prefabs?.[instance.prefab]
    if (!prefab) throw Error('Unknown prefab ' + instance.prefab + ' for ' + prefix)
    yield { prefix, instance, prefab }
  }
}

// Keep the authored scene compact. Only root parts receive an instance pose.
export function expandedParts(scene: Scene) {
  const parts: Parts = scene.instances || scene.fibers ? { ...scene.parts } : (scene.parts ?? {})
  const roots = new Map<string, NonNullable<Scene['instances']>[string]>()
  const sources = new Map<string, { part: string; placement?: string }>()
  // Independent static primitives reuse one mesh per kind. Keep the original
  // bound on hierarchy depth, custom geometry, prefab expansion and live scenes.
  const staticAssembly =
    scene.generator === 'assembly' && !scene.game && !scene.physics && !scene.animation
  let count = Object.keys(parts).length
  const limit = staticAssembly ? 2048 : 512
  let shared: number | undefined
  function checkBudget() {
    if (count > limit) throw Error('Limit of ' + limit + ' parts exceeded')
    if (count <= 512) return
    shared ??= Object.values(scene.parts ?? {}).filter(
      (part) => !part.parent && part.shape !== 'procedural' && part.shape !== 'mesh',
    ).length
    if (count - shared > 512)
      throw Error('Above 512 parts only independent static primitives can extend the assembly')
  }
  checkBudget()
  for (const [name, prefab] of Object.entries(scene.prefabs ?? {})) {
    const names = Object.keys(prefab.parts)
    if (!names.length || names.length > 512) throw Error('Expected 1–512 parts in prefab ' + name)
    for (const local of Object.keys(prefab.bodies ?? {}))
      if (!Object.hasOwn(prefab.parts, local)) throw Error('Unknown prefab body ' + name + '.' + local)
    for (const [kind, links] of [
      ['joint', prefab.joints],
      ['spring', prefab.springs],
    ] as const) {
      for (const [local, link] of Object.entries(links ?? {})) {
        for (const endpoint of [link.a, link.b]) {
          if (!Object.hasOwn(prefab.bodies ?? {}, endpoint))
            throw Error(
              'Unknown local body ' + endpoint + ' in prefab ' + kind + ' ' + name + '.' + local,
            )
        }
      }
    }
    for (const [local, s] of Object.entries(prefab.springs ?? {})) {
      if (s.visual && !Object.hasOwn(prefab.parts, s.visual))
        throw Error('Unknown local visual ' + s.visual + ' in prefab spring ' + name + '.' + local)
    }
    for (const part of Object.values(prefab.parts))
      if (part.parent && !Object.hasOwn(prefab.parts, part.parent))
        throw Error('Missing parent in prefab ' + name + ': ' + part.parent)
  }
  for (const { prefix, instance, prefab } of placements(scene)) {
    for (const local of Object.keys(instance.materials ?? {}))
      if (!Object.hasOwn(prefab.parts, local)) throw Error('Unknown material override part ' + local)
    for (const [local, part] of Object.entries(prefab.parts)) {
      count++
      checkBudget()
      const name = objectId(prefix, local)
      if (Object.hasOwn(parts, name)) throw Error('Duplicate object ' + name)
      if (!part.parent) roots.set(name, instance)
      sources.set(name, {
        part: 'prefabs.' + instance.prefab + '.parts.' + local,
        placement: part.parent ? undefined : 'instances.' + prefix,
      })
      parts[name] = {
        ...part,
        parent: part.parent ? objectId(prefix, part.parent) : null,
        material: instance.materials?.[local] ?? part.material,
      }
    }
  }
  // Surface layers are rigid children with source-local vertices. Register
  // them in the same layout used by animation, physics and game capture.
  let strands = 0
  for (const [name, layer] of Object.entries(scene.fibers ?? {})) {
    count++
    checkBudget()
    if ((strands += layer.count) > 100000) throw Error('Limit of 100000 live fibers exceeded')
    if (parts[name] || scene.assets?.[name] || scene.shapes?.[name])
      throw Error('Name already in use ' + name)
    const source = scene.parts?.[layer.source]
    if (!source) throw Error('Expected an authored source part ' + layer.source)
    if (scene.physics?.bodies[name]) throw Error('Live fibers cannot be independent physics bodies')
    parts[name] = {
      shape: 'mesh',
      parent: layer.source,
      material: layer.material ?? source.material,
      position: [0, 0, 0],
      dimensions: [1, 1, 1],
    }
  }
  // Keep the source path explicit. Both local IDs and prefixes may contain underscores.
  function targets(name: string): { part: string; placement?: string } {
    return sources.get(name) ?? { part: 'parts.' + name }
  }
  return { parts, roots, targets }
}

/** Body velocities use world axes, just like explicitly authored bodies. */
export function expandedPhysics(scene: Scene): Scene['physics'] {
  if (!scene.instances) return scene.physics
  const springs = { ...scene.physics?.springs }
  const joints = { ...scene.physics?.joints }
  const bodies: Record<string, Body> = { ...scene.physics?.bodies }
  for (const { prefix, prefab } of placements(scene)) {
    for (const [local, body] of Object.entries(prefab.bodies ?? {})) {
      if (!scene.physics) throw Error('Prefab bodies require scene.physics with a bodies map')
      const name = objectId(prefix, local)
      if (Object.hasOwn(bodies, name)) throw Error('Duplicate physics body ' + name)
      const placed = { ...body }
      if (body.compound) {
        placed.compound = Object.fromEntries(
          Object.entries(body.compound).map(([part, spec]) => [objectId(prefix, part), spec]),
        )
      }
      if (placed.type === 'dynamic' && placed.vehicle) {
        placed.vehicle = {
          ...placed.vehicle,
          wheels: placed.vehicle.wheels.map((w) =>
            w.visual ? { ...w, visual: objectId(prefix, w.visual) } : w,
          ),
        }
      }
      bodies[name] = placed
    }
    for (const [local, joint] of Object.entries(prefab.joints ?? {})) {
      const name = objectId(prefix, local)
      if (Object.hasOwn(joints, name)) throw Error('Duplicate physics joint ' + name)
      joints[name] = { ...joint, a: objectId(prefix, joint.a), b: objectId(prefix, joint.b) }
    }
    for (const [local, spring] of Object.entries(prefab.springs ?? {})) {
      const name = objectId(prefix, local)
      if (Object.hasOwn(springs, name)) throw Error('Duplicate physics spring ' + name)
      springs[name] = {
        ...spring,
        a: objectId(prefix, spring.a),
        b: objectId(prefix, spring.b),
        ...(spring.visual ? { visual: objectId(prefix, spring.visual) } : {}),
      }
    }
  }
  return (
    scene.physics && {
      ...scene.physics,
      bodies,
      ...(Object.keys(joints).length ? { joints } : {}),
      ...(Object.keys(springs).length ? { springs } : {}),
    }
  )
}
