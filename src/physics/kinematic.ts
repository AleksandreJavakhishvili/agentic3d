import { Quaternion, Vector3, Matrix4 } from 'three'
import { animationTime, sampleTrack } from '../animation.js'
import type { expandedParts } from '../game/prefabs.js'
import { localPose } from '../pose.js'
import type { Scene } from '../types.js'

// Compile only the local transforms from this body up to its root.
// No geometry, schema parsing or scene cloning in the fixed-step loop.
export function driver(
  scene: Scene,
  name: string,
  bodies: Set<string>,
  layout: ReturnType<typeof expandedParts>,
) {
  const animation = scene.animation
  if (!animation) throw Error('Kinematic body requires animation: ' + name)
  const { parts, roots, targets } = layout
  const tracks = animation.tracks
  type Track = (typeof animation.tracks)[number]
  type Pose = Parameters<typeof localPose>[0]
  const chain: { part: Pose; position?: Track; rotation?: Track }[] = []
  let driven = false
  function append(part: Pose, path: string) {
    const position = tracks.find((t) => t.target === path + '.position')
    const rotation = tracks.find((t) => t.target === path + '.rotation')
    if (position || rotation) driven = true
    chain.push({ part, position, rotation })
  }
  for (let id: string | null | undefined = name; id; id = parts[id].parent) {
    if (!parts[id]) throw Error('Kinematic body needs an assembly part: ' + id)
    if (id !== name && bodies.has(id))
      throw Error('Kinematic body cannot inherit another physics body: ' + name)
    const paths = targets(id)
    append(parts[id], paths.part)
    if (paths.placement) append(roots.get(id)!, paths.placement)
  }
  if (!driven) throw Error('Missing position or rotation track for kinematic body ' + name)
  return (seconds: number) => {
    const time = animationTime(animation, seconds)
    const pose = new Matrix4()
    for (const { part, position, rotation } of chain) {
      const p = position ? sampleTrack(position, time) : part.position
      const r = rotation ? sampleTrack(rotation, time) : part.rotation
      if (typeof p === 'number' || typeof r === 'number') throw Error('Expected a transform track')
      pose.premultiply(localPose({ position: p, rotation: r }))
    }
    return {
      position: new Vector3().setFromMatrixPosition(pose),
      rotation: new Quaternion().setFromRotationMatrix(pose).normalize(),
    }
  }
}
