import { Matrix4 } from 'three'
import { sampleScene } from './animation.js'
import { expandedParts, expandedPhysics } from './game/prefabs.js'
import { openPhysics } from './physics.js'
import { evaluate } from './scene.js'
import type { Scene, Frame } from './types.js'

// An independent collider owns its world pose. A decorative child inherits
// the motion of its closest simulated ancestor, plus its own local tracks.
function bindings(scene: Scene, bodies: Set<string>) {
  const { parts } = expandedParts(scene)
  const keyed = new Set(
    scene.animation?.tracks
      .filter((t) => t.target.startsWith('parts.'))
      .map((t) => t.target.split('.')[1]),
  )
  for (const body of bodies) {
    for (let name: string | null | undefined = body; name; name = parts[name]?.parent) {
      if (keyed.has(name)) throw Error('Animation of ' + name + ' conflicts with physics body ' + body)
    }
  }
  const attachments = new Map<string, string>()
  for (const [name, part] of Object.entries(parts)) {
    if (bodies.has(name)) continue
    for (let parent = part.parent; parent; parent = parts[parent]?.parent) {
      if (bodies.has(parent)) {
        attachments.set(name, parent)
        break
      }
    }
  }
  return attachments
}

/** Stream absolute times in seconds. Each yielded model has independent world transforms. */
export function motionFrames(scene: Scene, times: Iterable<number>): AsyncGenerator<Frame> {
  const rest = evaluate(scene)
  const config = expandedPhysics(rest.scene)
  const attachments = config
    ? bindings(rest.scene, new Set(Object.keys(config.bodies)))
    : new Map<string, string>()
  return stream()
  async function* stream() {
    const world = config ? await openPhysics(rest) : undefined
    let tick = 0,
      previous = 0
    try {
      for (const time of times) {
        if (!Number.isFinite(time) || time < previous || time > 60)
          throw Error('Expected increasing motion times from 0 to 60 seconds')
        previous = time
        const frame = rest.scene.animation
          ? evaluate(sampleScene(rest.scene, time))
          : {
              scene: rest.scene,
              model: {
                meshes: rest.model.meshes,
                objects: Object.fromEntries(
                  Object.entries(rest.model.objects).map(([name, obj]) => [
                    name,
                    { ...obj, matrix: obj.matrix.slice() },
                  ]),
                ),
              },
            }
        if (world && Math.round(time / world.dt) > 0) {
          const end = Math.round(time / world.dt)
          while (tick < end) {
            world.step()
            tick++
          }
          const transforms = world.transforms()
          const deltas = new Map<string, Matrix4>()
          for (const [child, parent] of attachments) {
            const objects = frame.model.objects
            let delta = deltas.get(parent)
            if (!delta) {
              delta = new Matrix4()
                .fromArray(transforms[parent])
                .multiply(new Matrix4().fromArray(objects[parent].matrix).invert())
              deltas.set(parent, delta)
            }
            objects[child].matrix = new Matrix4()
              .fromArray(objects[child].matrix)
              .premultiply(delta)
              .toArray()
          }
          for (const [name, matrix] of Object.entries(transforms))
            frame.model.objects[name].matrix = matrix.slice()
        }
        yield frame
      }
    } finally {
      world?.free()
    }
  }
}
