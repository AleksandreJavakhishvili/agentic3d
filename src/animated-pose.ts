import { playbackTime } from './animation-clock.js'
import { Matrix4 } from 'three'
import { animationTime, rotationTravel, sampleTrack } from './animation.js'
import { expandedParts } from './game/prefabs.js'
import { localPose } from './pose.js'
import type { Scene } from './types.js'

type Transform = Parameters<typeof localPose>[0]
type Pose = {
  root?: string
  driven: boolean
  keyTimes(): number[]
  turn(seconds: number): number
  // Read-only result. Shared ancestors are sampled once per time.
  at(seconds: number): Matrix4
}

// Resolve each chain up to the nearest simulated parent. A body's dimensions
// scale its mesh only, so this pose always uses unscaled local millimetres.
export function poseSampler(scene: Scene, bodies: Set<string>, layout = expandedParts(scene)) {
  const { parts, roots, targets } = layout
  const animation = scene.animation
  const tracks = new Map(animation?.tracks.map((t) => [t.target, t]))
  const compiled = new Map<string, Pose>()
  function append(parent: Pose | undefined, part: Transform, path: string, root?: string): Pose {
    const position = tracks.get(path + '.position'),
      rotation = tracks.get(path + '.rotation')
    const fixed = position || rotation ? undefined : localPose(part)
    const driven = !fixed || !!parent?.driven
    let travel: ReturnType<typeof rotationTravel> | undefined
    let last = NaN
    const result = new Matrix4()
    return {
      root: parent?.root ?? root,
      driven,
      keyTimes() {
        return [
          ...(parent?.keyTimes() ?? []),
          ...[position, rotation].flatMap(
            (track) => track?.keys.map((k) => playbackTime(animation!, k.time)) ?? [],
          ),
        ]
      },
      turn(seconds) {
        const local = rotation ? (travel ??= rotationTravel(animation!, rotation))(seconds) : 0
        return local + (parent?.turn(seconds) ?? 0)
      },
      at(seconds) {
        if (last === seconds || (!driven && Number.isFinite(last))) return result
        if (fixed) result.copy(fixed)
        else {
          const time = animationTime(animation!, seconds)
          const p = position ? sampleTrack(position, time) : part.position
          const r = rotation ? sampleTrack(rotation, time) : part.rotation
          if (typeof p === 'number' || typeof r === 'number') throw Error('Expected a transform track')
          result.copy(localPose({ position: p, rotation: r }))
        }
        if (parent) result.premultiply(parent.at(seconds))
        last = seconds
        return result
      },
    }
  }
  function compile(id: string): Pose {
    const cached = compiled.get(id)
    if (cached) return cached
    const part = parts[id]
    if (!part) throw Error('Kinematic body needs an assembly part: ' + id)
    const paths = targets(id)
    const root = part.parent && bodies.has(part.parent) ? part.parent : undefined
    const parent =
      part.parent && !root
        ? compile(part.parent)
        : paths.placement
          ? append(undefined, roots.get(id)!, paths.placement)
          : undefined
    const pose = append(parent, part, paths.part, root)
    compiled.set(id, pose)
    return pose
  }
  return compile
}

export function validateBodyTracks(
  scene: Scene,
  config: NonNullable<Scene['physics']>,
  layout: ReturnType<typeof expandedParts>,
) {
  if (!scene.animation) return
  const { parts, targets } = layout
  const keyed = new Set(scene.animation?.tracks.map((t) => t.target.slice(0, t.target.lastIndexOf('.'))))
  for (const body of Object.keys(config.bodies)) {
    if (config.bodies[body].type === 'kinematic') continue
    for (let name: string | null | undefined = body; name; name = parts[name]?.parent) {
      const { part, placement } = targets(name)
      if (keyed.has(part) || (placement && keyed.has(placement)))
        throw Error('Animation of ' + name + ' conflicts with physics body ' + body)
    }
  }
}
