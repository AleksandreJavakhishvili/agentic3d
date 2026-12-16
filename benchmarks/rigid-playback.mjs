import { AnimationMixer, LoopOnce, Vector3, Box3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import validator from 'gltf-validator'
function position(v) {
  return new Vector3(v.x, -v.z, v.y).multiplyScalar(1000)
}
function inspect(scene, name) {
  const mesh = scene.getObjectByName(name)
  if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length)
    throw Error('Expected rigid mesh ' + name)
  const g = mesh.geometry
  g.computeBoundingBox()
  const box = g.boundingBox
  const center = box.getCenter(new Vector3())
  const size = box
    .getSize(new Vector3())
    .multiply(mesh.getWorldScale(new Vector3()))
    .multiplyScalar(1000)
  const axis = size.toArray().indexOf(Math.max(...size.toArray()))
  const a = center.clone().setComponent(axis, box.min.getComponent(axis))
  const b = center.clone().setComponent(axis, box.max.getComponent(axis))
  const points = []
  const attr = g.attributes.position
  for (let i = 0; i < attr.count; i++) points.push(new Vector3().fromBufferAttribute(attr, i))
  const world = (v) => position(v.clone().applyMatrix4(mesh.matrixWorld))
  const rest = points.map(world)
  return {
    center: () => world(center),
    vertices: () => points.map(world),
    tips: () => [world(a), world(b)],
    size: () =>
      box
        .getSize(new Vector3())
        .multiply(mesh.getWorldScale(new Vector3()))
        .multiplyScalar(1000)
        .toArray()
        .sort((a, b) => a - b),
    bounds: new Box3().setFromPoints(rest),
    drift: () => points.reduce((m, v, i) => Math.max(m, rest[i].distanceTo(world(v))), 0),
  }
}
export async function rigidPlayback(data, parts, fps, duration = 2) {
  const { issues } = await validator.validateBytes(data)
  if (issues.numErrors) throw Error(JSON.stringify(issues.messages.slice(0, 3)))
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
  if (animations.length !== 1 || !animations[0].tracks.length)
    throw Error('Expected one clip, got ' + animations.length)
  for (const track of animations[0].tracks) {
    if (
      track.times.length !== duration * fps + 1 ||
      track.times.some((v, i) => Math.abs(v - i / fps) > 1e-6)
    )
      throw Error('Expected ' + duration + ' seconds sampled at ' + fps + ' fps on ' + track.name)
  }
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  const pose = (t) => {
    mixer.setTime(t)
    scene.updateMatrixWorld(true)
  }
  pose(0)
  const meshes = Object.fromEntries(Object.keys(parts).map((k) => [k, inspect(scene, k)]))
  return { meshes, pose, animations, issues }
}
