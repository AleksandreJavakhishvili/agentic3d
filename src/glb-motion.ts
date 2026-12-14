import { sampleTimes } from './clip.js'
import type { GLTF } from '@gltf-transform/core'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { motionFrames } from './motion.js'
import { pose, type addShot } from './shot.js'
import type { Frame } from './types.js'

export const bakeSchema = z.strictObject({
  fps: z.number().int().min(1).max(120).default(30),
  duration: z.number().min(0.001).max(60).optional(),
  interpolation: z.enum(['LINEAR', 'STEP']).default('LINEAR'),
})
export type BakeOptions = z.input<typeof bakeSchema>
export function bakeSettings(scene: Frame['scene'], options: BakeOptions) {
  const { fps, duration, interpolation } = bakeSchema.parse({
    ...options,
    duration: options.duration ?? scene.animation?.duration ?? 1,
  })
  const staticTracks =
    scene.animation?.tracks
      .map((t) => t.target)
      .filter((t) => t === 'camera.span' || t === 'exposure' || t.endsWith('.power')) ?? []
  return { fps, duration: duration!, interpolation, staticTracks }
}

type Path = 'translation' | 'rotation' | 'scale'
type Add = (
  data: Float32Array,
  bounds: { min: number[]; max: number[] } | undefined,
  kind: 'SCALAR' | 'VEC3' | 'VEC4',
) => number

export async function bakeMotion(
  doc: GLTF.IGLTF,
  frame: Frame,
  options: BakeOptions,
  shot: ReturnType<typeof addShot> | undefined,
  add: Add,
  addPosition: (data: Float32Array) => number,
) {
  const settings = bakeSettings(frame.scene, options)
  const { duration, fps, interpolation } = settings
  const times = sampleTimes(duration, fps)
  const nodes = doc.nodes!
  if (nodes.length * times.length > 1_000_000)
    throw Error('Motion exceeds one million node samples. Reduce duration or fps.')
  const tracks = new Map<number, Partial<Record<Path, Float32Array>>>()
  // Each distinct sampled deformation contributes a position delta.
  // Reuse poses on release and during holds. -1 denotes the base mesh.
  const morphs = new Map<number, { poses: Float32Array[]; indices: number[] }>()
  let morphVertices = 0
  let index = 0
  function record(node: number, path: Path, value: number[]) {
    const channels = tracks.get(node) ?? {}
    tracks.set(node, channels)
    const n = value.length,
      offset = index * n
    const values = (channels[path] ??= new Float32Array(times.length * n))
    // q and -q encode the same pose. Keep successive samples in one hemisphere.
    if (
      path === 'rotation' &&
      index &&
      value.reduce((sum, v, i) => sum + v * values[offset - n + i], 0) < 0
    )
      value = value.map((v) => -v)
    values.set(value, offset)
  }
  function recordPose(node: number, p: ReturnType<typeof pose>) {
    record(node, 'translation', p.translation)
    record(node, 'rotation', p.rotation)
  }
  const m = new Matrix4(),
    p = new Vector3(),
    q = new Quaternion(),
    s = new Vector3(),
    check = new Matrix4()
  for await (const { model, scene } of motionFrames(frame.scene, times)) {
    for (const child of nodes[0].children!) {
      const name = nodes[child].name!
      if (scene.fibers?.[name]?.compressAgainst) {
        const key = model.objects[name].mesh
        const rest = frame.model.meshes[key].positions
        const delta = Float32Array.from(model.meshes[key].positions, (v, i) => v - rest[i])
        const morph = morphs.get(child) ?? { poses: [], indices: [] }
        morphs.set(child, morph)
        let target = -1
        if (delta.some((v) => Math.abs(v) > 1e-7)) {
          target = morph.poses.findIndex((p) => p.every((v, i) => v === delta[i]))
          if (target < 0) {
            morphVertices += delta.length / 3
            if (morphVertices > 2_000_000 || morph.poses.length >= 128)
              throw Error(
                'Motion exceeds 128 morph targets per mesh or two million morph vertices. Reduce fps or fiber count.',
              )
            target = morph.poses.push(delta) - 1
          }
        }
        morph.indices.push(target)
      }
      m.fromArray(model.objects[name].matrix).decompose(p, q, s)
      q.normalize()
      check.compose(p, q, s)
      if (m.elements.some((v, i) => Math.abs(v - check.elements[i]) > 1e-6 * Math.max(1, Math.abs(v))))
        throw Error('Cannot bake sheared transform for ' + name)
      record(child, 'translation', p.toArray())
      record(child, 'rotation', q.toArray())
      record(child, 'scale', s.toArray())
    }
    if (shot) {
      recordPose(shot.camera, pose(scene.camera.eye, scene.camera.target))
      for (const [id, node] of shot.lights) {
        const l = scene.lights[id]
        recordPose(node, pose(l.position, l.target ?? [0, 0, 0], l.roll))
      }
    }
    index++
  }
  const animation: GLTF.IAnimation = {
    name: frame.scene.name,
    channels: [],
    samplers: [],
    extras: { agentic3dMotion: settings },
  }
  let input: number | undefined
  for (const [node, channels] of tracks) {
    delete nodes[node].matrix
    for (const path of Object.keys(channels) as Path[]) {
      const data = channels[path]!,
        n = path === 'rotation' ? 4 : 3
      nodes[node][path] = Array.from(data.subarray(0, n))
      if (!data.some((v, i) => Math.abs(v - data[i % n]) > 1e-7)) continue
      input ??= add(new Float32Array(times), { min: [0], max: [Math.fround(duration)] }, 'SCALAR')
      const output = add(data, undefined, n === 4 ? 'VEC4' : 'VEC3')
      const sampler = animation.samplers.push({ input, output, interpolation }) - 1
      animation.channels.push({ sampler, target: { node, path } })
    }
  }
  for (const [node, { poses, indices }] of morphs) {
    if (!poses.length) continue
    const mesh = doc.meshes![nodes[node].mesh!]
    mesh.primitives[0].targets = poses.map((delta) => ({ POSITION: addPosition(delta) }))
    const weights = new Float32Array(times.length * poses.length)
    indices.forEach((id, i) => {
      if (id >= 0) weights[i * poses.length + id] = 1
    })
    mesh.weights = Array.from(weights.subarray(0, poses.length))
    input ??= add(new Float32Array(times), { min: [0], max: [Math.fround(duration)] }, 'SCALAR')
    const output = add(weights, undefined, 'SCALAR')
    const sampler = animation.samplers.push({ input, output, interpolation }) - 1
    animation.channels.push({ sampler, target: { node, path: 'weights' } })
  }
  if (!animation.channels.length)
    throw Error('No changing transforms sampled. Check motion settings, shot and fps.')
  doc.animations = [animation]
}
