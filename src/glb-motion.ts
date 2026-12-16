import { deforms, sampleTimes, MotionSamplingError } from './clip.js'
import type { GLTF } from '@gltf-transform/core'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { timeline, type CaptureSource } from './timeline.js'
import { pose, type addShot } from './shot.js'
import type { Frame } from './types.js'

export const bakeRate = z.int().min(1).max(240)
export const bakeSchema = z.strictObject({
  fps: bakeRate.default(30),
  extraTimes: z
    .array(z.number().positive().max(60))
    .min(1)
    .max(128)
    .optional()
    .describe(
      'Additional source pose times in seconds, strictly inside the clip and distinct from regular keys at GLB precision.',
    ),
  duration: z.number().min(0.001).max(60).optional(),
  interpolation: z.enum(['LINEAR', 'STEP']).default('LINEAR'),
})
export type BakeOptions = z.input<typeof bakeSchema>
export function bakeSettings(scene: Frame['scene'], options: BakeOptions, capture: CaptureSource = {}) {
  return settingsFor(scene, options, timeline(scene, capture).duration)
}
function settingsFor(scene: Frame['scene'], options: BakeOptions, defaultDuration: number) {
  if (!defaultDuration && options.duration === undefined)
    throw Error('A tick-zero capture has no duration. Export a single pose without motion.')
  const { fps, duration, interpolation, extraTimes } = bakeSchema.parse({
    ...options,
    duration: options.duration ?? defaultDuration,
  })
  const staticTracks =
    scene.animation?.tracks
      .map((t) => t.target)
      .filter(
        (t) =>
          t === 'camera.span' ||
          t === 'camera.aperture' ||
          t === 'camera.focusDistance' ||
          t === 'exposure' ||
          t.endsWith('.power'),
      ) ?? []
  return { fps, duration: duration!, interpolation, staticTracks, ...(extraTimes && { extraTimes }) }
}

export function bakeTimes({ duration, fps, extraTimes }: ReturnType<typeof bakeSettings>) {
  const times = sampleTimes(duration, fps)
  if (!extraTimes) return times
  const used = new Set(times.map(Math.fround))
  for (const time of extraTimes) {
    const knot = Math.fround(time)
    if (knot >= Math.fround(duration) || used.has(knot))
      throw Error(
        'Extra bake times must be inside the clip and distinct from all other keys at GLB precision',
      )
    used.add(knot)
    times.push(time)
  }
  return times.sort((a, b) => a - b)
}

type Path = 'translation' | 'rotation' | 'scale'
type Add = (
  data: Float32Array,
  bounds: { min: number[]; max: number[] } | undefined,
  kind: 'SCALAR' | 'VEC3' | 'VEC4',
) => number

// Part dimensions scale only the mesh. Put its rigid frame above the mesh
// so children follow its interpolated rotation without inheriting that scale.
// Simulations and replay can move or hide nodes independently. Keep their
// existing absolute channels, along with meshes deformed in world space.
function rigidFrames(nodes: GLTF.INode[], frame: Frame, capture: CaptureSource) {
  const meshes = nodes[0].children!
  const parents = new Map<number, number>()
  const pivots = new Map<number, number>()
  const { scene } = frame
  if (!capture.replay && !capture.simulation && !scene.physics && scene.parts) {
    const ids = new Map(meshes.map((id) => [nodes[id].name!, id]))
    for (const child of meshes) {
      const name = nodes[child].name!
      const ref = scene.parts[name]?.parent
      if (!ref || deforms(scene, name) || deforms(scene, ref)) continue
      const parent = ids.get(ref)
      if (parent === undefined) continue
      parents.set(child, parent)
      if (!pivots.has(parent)) {
        pivots.set(parent, nodes.push({ name: ref + ' pivot', children: [parent] }) - 1)
      }
    }
    const roots: number[] = []
    for (const mesh of meshes) {
      const parent = parents.get(mesh)
      const children = parent === undefined ? roots : nodes[pivots.get(parent)!].children!
      children.push(pivots.get(mesh) ?? mesh)
    }
    nodes[0].children = roots
  }
  return { meshes, parents, pivots }
}

export async function bakeMotion(
  doc: GLTF.IGLTF,
  frame: Frame,
  options: BakeOptions,
  capture: CaptureSource,
  shot: ReturnType<typeof addShot> | undefined,
  add: Add,
  addPosition: (data: Float32Array) => number,
) {
  const source = timeline(frame.scene, capture)
  const settings = settingsFor(frame.scene, options, source.duration)
  const { duration, interpolation } = settings
  const times = bakeTimes(settings)
  const nodes = doc.nodes!
  const { meshes, parents, pivots } = rigidFrames(nodes, frame, capture)
  if (nodes.length * times.length > 1_000_000)
    throw new MotionSamplingError('Motion exceeds one million node samples. Reduce duration or fps.')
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
    parentPosition = new Vector3(),
    parentMatrix = new Matrix4(),
    inverseRotation = new Quaternion(),
    check = new Matrix4()
  // Rule transitions can occur entirely between two sampled transforms.
  const switches = new Map<string, number[]>()
  let previousHidden: readonly string[] = []
  let hidden = new Set<string>()
  let count = 0
  function visibility(tick: number, session: { dt: number; hiddenObjects(): readonly string[] }) {
    const ids = session.hiddenObjects()
    if (ids === previousHidden) return
    previousHidden = ids
    const next = new Set(ids)
    const time = Math.min(duration, tick * session.dt)
    for (const name of new Set([...next, ...hidden])) {
      if (next.has(name) === hidden.has(name)) continue
      if (++count > 1_000_000) throw Error('Motion exceeds one million visibility changes.')
      const keys = switches.get(name) ?? [0]
      keys.push(time)
      switches.set(name, keys)
    }
    hidden = next
  }
  const lastPose = new Map<number, number[]>()
  for await (const { model, scene } of source.frames(times, visibility)) {
    for (const child of meshes) {
      const name = nodes[child].name!
      const object = model.objects[name]
      // Keep hidden nodes in the fixed GLB hierarchy. Hold their last transform
      // so a collected object never interpolates back to its spawn point.
      if (object) lastPose.set(child, object.matrix)
      if (deforms(scene, name)) {
        const key = frame.model.objects[name].mesh
        const rest = frame.model.meshes[key].positions
        const delta = Float32Array.from(
          object ? model.meshes[key].positions : rest,
          (v, i) => v - rest[i],
        )
        const morph = morphs.get(child) ?? { poses: [], indices: [] }
        morphs.set(child, morph)
        let target = -1
        if (delta.some((v) => Math.abs(v) > 1e-7)) {
          target = morph.poses.findIndex((p) => p.every((v, i) => v === delta[i]))
          if (target < 0) {
            morphVertices += delta.length / 3
            if (morphVertices > 2_000_000 || morph.poses.length >= 128)
              throw new MotionSamplingError(
                'Motion exceeds 128 morph targets per mesh or two million morph vertices. Reduce fps or fiber count.',
              )
            target = morph.poses.push(delta) - 1
          }
        }
        morph.indices.push(target)
      }
      m.fromArray(lastPose.get(child) ?? frame.model.objects[name].matrix).decompose(p, q, s)
      q.normalize()
      check.compose(p, q, s)
      if (m.elements.some((v, i) => Math.abs(v - check.elements[i]) > 1e-6 * Math.max(1, Math.abs(v))))
        throw Error('Cannot bake sheared transform for ' + name)
      const parent = parents.get(child)
      if (parent !== undefined) {
        const matrix = model.objects[nodes[parent].name!].matrix
        parentMatrix.fromArray(matrix)
        p.sub(parentPosition.setFromMatrixPosition(parentMatrix))
        inverseRotation.setFromRotationMatrix(check.extractRotation(parentMatrix)).normalize().invert()
        p.applyQuaternion(inverseRotation)
        q.premultiply(inverseRotation).normalize()
      }
      const pivot = pivots.get(child)
      if (pivot !== undefined) delete nodes[child].matrix
      record(pivot ?? child, 'translation', p.toArray())
      record(pivot ?? child, 'rotation', q.toArray())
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
  // A separate parent keeps authored scale interpolation independent of hiding.
  nodes[0].children = nodes[0].children!.map((child) => {
    const name = nodes[child].name!
    const keys = switches.get(name)
    if (!keys) return child
    const node = nodes.push({ name: name + ' visibility', children: [child] }) - 1
    const scales = keys.flatMap((_, i) => (i % 2 ? [0, 0, 0] : [1, 1, 1]))
    // A visibility-only clip must last through the requested end time.
    if (Math.fround(keys.at(-1)!) < Math.fround(duration)) {
      keys.push(duration)
      scales.push(...scales.slice(-3))
    }
    const input = add(new Float32Array(keys), { min: [0], max: [Math.fround(duration)] }, 'SCALAR')
    const output = add(new Float32Array(scales), undefined, 'VEC3')
    const sampler = animation.samplers.push({ input, output, interpolation: 'STEP' }) - 1
    animation.channels.push({ sampler, target: { node, path: 'scale' } })
    return node
  })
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
    throw new MotionSamplingError('No changing transforms sampled. Check motion settings, shot and fps.')
  doc.animations = [animation]
}
