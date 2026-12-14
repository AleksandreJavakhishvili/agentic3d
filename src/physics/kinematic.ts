import { Quaternion, Vector3, Matrix4 } from 'three'
import { animationTime, sampleTrack } from '../animation.js'
import { expandedParts } from '../game/prefabs.js'
import { localPose } from '../pose.js'
import type { Scene } from '../types.js'

// Compile only the local transforms from this body up to its root.
// No geometry, schema parsing or scene cloning in the fixed-step loop.
export function driver(scene: Scene, name: string, bodies: Set<string>) {
  const animation = scene.animation
  if (!animation) throw Error('Kinematic body requires animation: ' + name)
  const { parts, roots } = expandedParts(scene)
  type Track = (typeof animation.tracks)[number]
  const chain: { part: (typeof parts)[string]; position?: Track; rotation?: Track; root?: Matrix4 }[] =
    []
  let driven = false
  for (let id: string | null | undefined = name; id; id = parts[id].parent) {
    if (!parts[id]) throw Error('Kinematic body needs an assembly part: ' + id)
    if (id !== name && bodies.has(id))
      throw Error('Kinematic body cannot inherit another physics body: ' + name)
    const position = animation.tracks.find((t) => t.target === 'parts.' + id + '.position')
    const rotation = animation.tracks.find((t) => t.target === 'parts.' + id + '.rotation')
    if (position || rotation) driven = true
    const root = roots.get(id)
    chain.push({ part: parts[id], position, rotation, root: root && localPose(root) })
  }
  if (!driven) throw Error('Missing position or rotation track for kinematic body ' + name)
  return (seconds: number) => {
    const time = animationTime(animation, seconds)
    const pose = new Matrix4()
    for (const { part, position, rotation, root } of chain) {
      const p = position ? sampleTrack(position, time) : part.position
      const r = rotation ? sampleTrack(rotation, time) : part.rotation
      if (typeof p === 'number' || typeof r === 'number') throw Error('Expected a transform track')
      pose.premultiply(localPose({ position: p, rotation: r }))
      if (root) pose.premultiply(root)
    }
    return {
      position: new Vector3().setFromMatrixPosition(pose),
      rotation: new Quaternion().setFromRotationMatrix(pose).normalize(),
    }
  }
}
