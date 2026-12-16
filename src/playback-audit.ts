import { MotionSamplingError } from './clip.js'
import { NodeIO, type Node, type AnimationSampler, type Accessor, type Mesh } from '@gltf-transform/core'
import {
  KHRMaterialsClearcoat,
  KHRLightsPunctual,
  KHRMaterialsIOR,
  KHRMaterialsTransmission,
} from '@gltf-transform/extensions'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { meshPacket, type IndexedModel } from './mesh-packet.js'
import { fixedBatch } from './physics/rigid-runtime.js'

const name = z.string().min(1).max(256)
export const excursionPoint = {
  object: name,
  axis: z.enum(['x', 'y', 'z']),
  vertex: z.union([z.int().nonnegative(), z.literal('center')]),
}
const excursion = z
  .strictObject({
    ...excursionPoint,
    start: z.number().nonnegative(),
    end: z.number().positive(),
    minMm: z.number().nonnegative(),
    maxMm: z.number().nonnegative(),
  })
  .refine((r) => r.minMm <= r.maxMm, 'Expected minMm <= maxMm')
const projection = z.strictObject({
  object: name,
  vertices: z.tuple([z.int().nonnegative(), z.int().nonnegative()]),
  view: z
    .tuple([z.number(), z.number(), z.number()])
    .refine((v) => Math.hypot(...v) > 0, 'Expected nonzero viewing direction'),
  minMm: z.number().nonnegative(),
})
const bend = z.strictObject({
  joints: z
    .tuple([name, name, name])
    .refine((ids) => new Set(ids).size === 3, 'Use distinct root, middle and tip'),
  direction: z
    .tuple([z.number(), z.number(), z.number()])
    .refine((v) => Math.hypot(...v) > 0, 'Expected nonzero bend direction'),
  minMm: z.number().nonnegative().default(0),
})
export const playbackShape = {
  bends: z
    .array(bend)
    .max(64)
    .default([])
    .describe(
      'Check middle joint offset from the root-tip line toward a world direction (Z up). Zero permits straight poses. Direction must not be parallel to the line.',
    ),
  projections: z
    .array(projection)
    .max(128)
    .default([])
    .describe(
      'Minimum projected length between two rigid mesh vertices under an orthographic view direction in world axes (Z up).',
    ),
  excursions: z
    .array(excursion)
    .max(128)
    .default([])
    .describe(
      'Peak-to-peak travel of a zero-based rigid mesh vertex or local bounds center along a world axis in mm (Z up) over an inclusive time window.',
    ),
  chains: z
    .array(z.array(name).min(3).max(65))
    .max(64)
    .default([])
    .describe(
      'Alternating joint, link, joint names. Link ends are face centers along its longest scaled local bounds axis.',
    ),
  planted: z
    .array(name)
    .max(128)
    .default([])
    .describe('Rigid meshes whose bounds must stay fixed through playback.'),
  waypoints: z
    .array(
      z.strictObject({
        object: name,
        time: z.number().nonnegative(),
        centerMm: z.tuple([z.number(), z.number(), z.number()]),
      }),
    )
    .max(128)
    .default([])
    .describe(
      'Check transformed local bounds centers at specified seconds in Agentic3D world coordinates (mm, Z up).',
    ),
  contacts: z
    .array(
      z.strictObject({
        object: name,
        start: z.number().nonnegative(),
        end: z.number().positive(),
        ground: z.boolean().default(false),
      }),
    )
    .max(128)
    .default([])
    .describe(
      'Hold a mesh fixed over an inclusive interval in seconds. Ground also checks its bounds touch world Y=0 during stance and never sink below it throughout glTF playback.',
    ),
  loop: z
    .array(name)
    .max(128)
    .default([])
    .describe('Rigid meshes whose start and end poses must match.'),
  toleranceMm: z.number().nonnegative().default(0.5),
  substeps: z
    .int()
    .min(1)
    .max(120)
    .default(10)
    .describe('Equal subdivisions of each glTF key interval, including both clip endpoints.'),
}
const schema = z.strictObject(playbackShape)
type Rule = {
  kind:
    'bend' | 'projection' | 'excursion' | 'link' | 'planted' | 'loop' | 'contact' | 'floor' | 'waypoint'
  time?: number
  centerMm?: [number, number, number]
  start?: number
  end?: number
  ground?: boolean
  object: string
  joints?: [string, string]
  bend?: z.output<typeof bend>
  projection?: z.output<typeof projection>
  excursion?: z.output<typeof excursion>
}
function rulesFor({
  bends,
  projections,
  excursions,
  chains,
  planted,
  contacts,
  waypoints,
  loop,
}: z.output<typeof schema>) {
  const rules: Rule[] = []
  for (const chain of chains) {
    if (chain.length % 2 === 0) throw Error('A chain must end with a joint')
    for (let i = 1; i < chain.length; i += 2) {
      const [a, link, b] = chain.slice(i - 1, i + 2)
      if (new Set([a, link, b]).size !== 3)
        throw Error('Use three distinct names for a link and its joints')
      rules.push({ kind: 'link', object: link, joints: [a, b] })
    }
  }
  for (const object of planted) rules.push({ kind: 'planted', object })
  const floors = new Set<string>()
  for (const contact of contacts) {
    rules.push({ kind: 'contact', ...contact })
    if (contact.ground) floors.add(contact.object)
  }
  for (const object of floors) rules.push({ kind: 'floor', object })
  for (const point of waypoints) rules.push({ kind: 'waypoint', ...point })
  for (const object of loop) rules.push({ kind: 'loop', object })
  for (const excursion of excursions)
    rules.push({ kind: 'excursion', object: excursion.object, excursion })
  for (const projection of projections)
    rules.push({ kind: 'projection', object: projection.object, projection })
  for (const b of bends) {
    const [a, object, c] = b.joints
    rules.push({ kind: 'bend', object, joints: [a, c], bend: b })
  }
  if (!rules.length || rules.length > 256)
    throw Error('Choose 1–256 link, planted, contact, waypoint, projection, excursion or loop checks')
  return rules
}

// Material splits share a rigid transform. Number vertices in primitive order,
// retaining duplicates so a point can be identified from accessor offsets.
function playbackGeometry(mesh: Mesh, id: string, allowMorph: boolean) {
  const primitives = mesh.listPrimitives()
  if (
    !primitives.length ||
    (allowMorph && primitives.length !== 1 && primitives.some((p) => p.listTargets().length))
  )
    throw Error('Expected one primitive for deformable playback: ' + id)
  const parts = primitives.map((primitive) => {
    if (primitive.getMode() !== 4 || (!allowMorph && primitive.listTargets().length))
      throw Error('Expected a rigid triangle mesh: ' + id)
    const pos = primitive.getAttribute('POSITION')
    const positions = pos?.getArray(),
      indices = primitive.getIndices()?.getArray()
    if (
      !positions ||
      !indices ||
      pos?.getType() !== 'VEC3' ||
      pos.getNormalized() ||
      positions.length % 3 ||
      indices.length % 3
    )
      throw Error('Expected indexed geometry with float positions: ' + id)
    return { positions, indices }
  })
  if (parts.length === 1) return parts[0]
  const n = parts.reduce((s, p) => s + p.positions.length, 0)
  const m = parts.reduce((s, p) => s + p.indices.length, 0)
  if (n + m > 8000000) throw Error('Playback geometry exceeds size limit')
  const positions = new Float32Array(n),
    indices = new Uint32Array(m)
  let offset = 0,
    j = 0
  for (const part of parts) {
    positions.set(part.positions, offset)
    for (const index of part.indices) {
      if (!Number.isInteger(index) || index < 0 || index >= part.positions.length / 3)
        throw Error('Invalid primitive index: ' + id)
      indices[j++] = index + offset / 3
    }
    offset += part.positions.length
  }
  return { positions, indices }
}

// Measure local indexed geometry once. Reuse the same bounds kernel as product exports.
function localBounds(nodes: Map<string, Node>, module?: WebAssembly.Module, allowMorph = false) {
  const model: IndexedModel = { objects: Object.create(null), meshes: Object.create(null) }
  const meshIds = new Map<Mesh, string>()
  for (const [id, node] of nodes) {
    const mesh = node.getMesh()!
    if (node.getSkin()) throw Error('Expected a rigid triangle mesh: ' + id)
    const key = meshIds.get(mesh) ?? id
    if (!meshIds.has(mesh)) {
      meshIds.set(mesh, key)
      model.meshes[key] = playbackGeometry(mesh, id, allowMorph)
    }
    model.objects[id] = {
      mesh: key,
      material: '',
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    }
  }
  const task = meshPacket(model, [...nodes.keys()], { kernel: 'mesh_extents_v1', module })
  if (task.run()) throw Error('Invalid playback geometry')
  return {
    model,
    bounds: new Map([...nodes.values()].map((node, i) => [node, task.packet.slice(8 * i, 8 * i + 6)])),
  }
}

export async function decodePlayback(
  bytes: Uint8Array,
  selection: Set<string> | 'all',
  module?: WebAssembly.Module,
  allowMorph = false,
) {
  const io = new NodeIO().registerExtensions([
    KHRMaterialsClearcoat,
    KHRLightsPunctual,
    KHRMaterialsIOR,
    KHRMaterialsTransmission,
  ])
  const root = (await io.readBinary(bytes)).getRoot()
  const scene = root.getDefaultScene() ?? (root.listScenes().length === 1 ? root.listScenes()[0] : null)
  if (!scene || root.listAnimations().length !== 1)
    throw Error('Expected a default scene with one animation')
  const objects = new Map<string, Node>()
  scene.traverse((node) => {
    const id = node.getName()
    if (!node.getMesh() || (selection !== 'all' && !selection.has(id))) return
    if (!id) throw Error('Visibility needs named mesh nodes')
    if (objects.has(id)) throw Error('Ambiguous mesh name: ' + id)
    objects.set(id, node)
  })
  const selected = selection === 'all' ? new Set(objects.keys()) : selection
  const nodes = new Map<Node, number>()
  for (const id of selected) {
    const object = objects.get(id)
    if (!object) throw Error('Missing mesh: ' + id)
    const path: Node[] = []
    for (let n: Node | null = object; n && !nodes.has(n); n = n.getParentNode()) path.push(n)
    for (const n of path.reverse()) nodes.set(n, nodes.size + 1)
  }
  const { bounds, model } = localBounds(objects, module, allowMorph)
  const tracks = new Map<Node, Map<string, AnimationSampler>>()
  const keys = new Set([0])
  const inputs = new Set<Accessor>()
  for (const channel of root.listAnimations()[0].listChannels()) {
    const node = channel.getTargetNode(),
      sampler = channel.getSampler(),
      path = channel.getTargetPath()
    if (!node || !sampler || !path) throw Error('Invalid playback channel')
    const input = sampler.getInput()
    if (!input || input.getType() !== 'SCALAR') throw Error('Missing sample times')
    if (!inputs.has(input)) {
      inputs.add(input)
      const samples = input.getArray()
      if (!samples?.length) throw Error('Missing sample times')
      for (const time of samples) {
        if (!Number.isFinite(time) || time < 0) throw Error('Invalid playback sample time')
        keys.add(time)
        if (keys.size > 30001) throw Error('Too many playback keys')
      }
    }
    if (!nodes.has(node)) continue
    if ((path === 'weights' && !allowMorph) || sampler.getInterpolation() === 'CUBICSPLINE')
      throw Error('Expected LINEAR or STEP rigid transforms')
    const fields = tracks.get(node) ?? new Map<string, AnimationSampler>()
    if (fields.has(path)) throw Error('Duplicate animation channel')
    fields.set(path, sampler)
    tracks.set(node, fields)
  }
  const duration = Math.max(...keys)
  function packet(times: number[], ruleCount: number, toleranceMm: number) {
    const count = times.length
    if (count < 2 || count > 30001 || nodes.size > 4096 || count * (nodes.size + ruleCount) > 4_000_000)
      throw new MotionSamplingError(
        'Playback needs 2–30001 samples and at most four million node and rule evaluations',
      )
    const chunks: ArrayLike<number>[] = [[nodes.size, count, ruleCount, toleranceMm], times]
    for (const [node] of nodes) {
      const parent = node.getParentNode()
      chunks.push([parent ? nodes.get(parent)! : 0], bounds.get(node) ?? [0, 0, 0, 0, 0, 0])
      for (const [path, rest] of [
        ['translation', node.getTranslation()],
        ['rotation', node.getRotation()],
        ['scale', node.getScale()],
      ] as const) {
        const sampler = tracks.get(node)?.get(path)
        if (!sampler) {
          chunks.push([1, 0, 0], rest)
          continue
        }
        const input = sampler.getInput()!.getArray(),
          output = sampler.getOutput()
        const values = output?.getArray()
        if (
          !input ||
          !values ||
          output?.getNormalized() ||
          output?.getType() !== (path === 'rotation' ? 'VEC4' : 'VEC3') ||
          values.length !== rest.length * input.length
        )
          throw Error('Invalid transform channel: ' + node.getName())
        chunks.push([input.length, Number(sampler.getInterpolation() === 'STEP')], input, values)
      }
    }
    const index = (id: string) => nodes.get(objects.get(id)!)!
    return { chunks, index }
  }
  const morphs = new Map<string, MorphTrack>()
  let budget = 2_000_000
  if (allowMorph)
    for (const [id, node] of objects) {
      const mesh = node.getMesh()!
      const primitive = mesh.listPrimitives()[0]
      const list = primitive.listTargets()
      const sampler = tracks.get(node)?.get('weights')
      if (!list.length && !sampler) continue
      const count = primitive.getAttribute('POSITION')!.getCount()
      budget -= count * list.length
      if (!list.length || list.length > 128 || budget < 0)
        throw Error('Invalid morph target count: ' + id)
      const targets = list.map((target) => {
        const pos = target.getAttribute('POSITION')
        const data = pos?.getArray()
        if (
          !pos ||
          !(data instanceof Float32Array) ||
          pos.getNormalized() ||
          pos.getType() !== 'VEC3' ||
          pos.getCount() !== count
        )
          throw Error('Invalid morph positions: ' + id)
        return data
      })
      const rest = node.getWeights().length ? node.getWeights() : mesh.getWeights()
      const times = sampler?.getInput()?.getArray() ?? [0]
      const output = sampler?.getOutput()
      const values = sampler ? output?.getArray() : rest.length ? rest : Array(list.length).fill(0)
      if (
        !values ||
        values.length !== times.length * list.length ||
        (sampler &&
          (output?.getType() !== 'SCALAR' ||
            output.getNormalized() ||
            !(values instanceof Float32Array)))
      )
        throw Error('Invalid morph weights: ' + id)
      morphs.set(id, { targets, times, values, step: sampler?.getInterpolation() === 'STEP' })
    }
  function requireInvertibleScale() {
    for (const node of nodes.keys()) {
      const channel = tracks.get(node)?.get('scale')
      const values = channel ? channel.getOutput()?.getArray() : node.getScale()
      if (!values?.length || values.length % 3) throw Error('Invalid scale channel')
      for (let i = 0; i < values.length; i++) {
        if (
          !Number.isFinite(values[i]) ||
          values[i] === 0 ||
          (i >= 3 &&
            channel?.getInterpolation() !== 'STEP' &&
            Math.sign(values[i]) !== Math.sign(values[i - 3]))
        )
          throw Error('Self-contact requires invertible scales: ' + node.getName())
      }
    }
  }
  function centerOf(object: string) {
    const box = boundsOf(object)
    return [0, 1, 2].map((i) => (box[i] + box[i + 3]) / 2)
  }
  function capture(samples: number[], rotating = new Set<string>()) {
    if (samples.length > 4096 || samples.length * selected.size > 76800)
      throw Error('Too many source comparison poses')
    const { chunks, index } = packet(samples, selected.size, 0)
    for (const id of selected) chunks.push([7, index(id), Number(rotating.has(id)), 0])
    const count = 16 * samples.length * selected.size
    return play(chunks, module, count).subarray(0, count)
  }
  function boundsOf(id: string) {
    return bounds.get(objects.get(id)!)!
  }
  return {
    duration,
    keys,
    model,
    packet,
    morphs,
    requireInvertibleScale,
    selected,
    centerOf,
    capture,
    boundsOf,
  }
}

function playbackPacket(
  kernel: 'pin_intervals_v1' | 'self_sweep_v1' | 'gap_intervals_v1' | 'playback_v2' | 'morph_v1',
  chunks: ArrayLike<number>[],
  module: WebAssembly.Module | undefined,
  reserve: number,
) {
  const size = chunks.reduce((n, chunk) => n + chunk.length, reserve)
  if (size > (kernel === 'playback_v2' ? 8_000_000 : 18_000_000))
    throw Error('Playback packet exceeds size limit')
  const batch = fixedBatch(kernel, size, module)
  let offset = 0
  for (const chunk of chunks) {
    batch.packet.set(chunk, offset)
    offset += chunk.length
  }
  return batch
}
function play(chunks: ArrayLike<number>[], module?: WebAssembly.Module, reserve = 0) {
  const batch = playbackPacket('playback_v2', chunks, module, reserve)
  const code = batch.run()
  if (code === -2)
    throw new MotionSamplingError(
      'Ambiguous half-turn along the rotation path. Increase the observation rate.',
    )
  if (code) throw Error('Invalid playback transforms, times or link dimensions')
  return batch.packet
}

export function playbackIntervals(duration: number, hz: number) {
  const intervals = Math.round(duration * hz)
  if (intervals < 2 || intervals >= 600) throw Error('Choose a playback rate yielding 3–600 samples')
  return intervals
}

// Use a uniform time grid, independent of knot density, for finite differences.
export async function playbackFrames(
  bytes: Uint8Array,
  selection: Set<string> | 'all',
  grid: number | number[],
  module?: WebAssembly.Module,
  rotating = new Set<string>(),
  mode: 'trajectory' | 'support' = 'support',
) {
  const clip = await decodePlayback(bytes, selection, module, true)
  return samplePlayback(clip, grid, module, rotating, mode)
}

// Each call creates a fresh frame iterator. A rate sweep shares only the
// decoded GLB, never the finite difference history of a previous grid.
export function samplePlayback(
  clip: Awaited<ReturnType<typeof decodePlayback>>,
  grid: number | number[],
  module?: WebAssembly.Module,
  rotating = new Set<string>(),
  mode: 'trajectory' | 'support' = 'support',
) {
  const { duration, model, packet, morphs, selected, capture } = clip
  const intervals = typeof grid === 'number' ? playbackIntervals(duration, grid) : grid.length - 1
  const samples =
    typeof grid === 'number'
      ? Array.from({ length: intervals + 1 }, (_, i) => (duration * i) / intervals)
      : grid
  if (Math.fround(samples.at(-1)!) !== duration)
    throw Error('GLB duration differs from source comparison')
  const matrices = capture(samples, rotating)
  const meshes: import('./types.js').Model['meshes'] = Object.create(null)
  for (const [name, mesh] of Object.entries(model.meshes)) {
    meshes[name] = { positions: Array.from(mesh.positions), indices: Array.from(mesh.indices) }
  }
  // Trajectory comparisons blend in the vertex comparison kernel. Support
  // needs the actual local mesh for each pose, including the previous frame.
  const animated = new Map<string, Float64Array>()
  let remaining = 2_000_000
  if (mode === 'support')
    for (const [id, morph] of morphs) {
      if (rotating.has(id)) throw Error('Rotational inertia requires a rigid mesh: ' + id)
      const base = meshes[model.objects[id].mesh].positions
      const size = base.length * samples.length
      remaining -= size / 3
      if (remaining < 0) throw Error('Playback exceeds two million deforming vertex samples')
      const batch = playbackPacket(
        'morph_v1',
        [
          [base.length / 3, samples.length, morph.targets.length],
          base,
          samples,
          ...morph.targets,
          [morph.times.length, Number(morph.step)],
          morph.times,
          morph.values,
        ],
        module,
        size,
      )
      if (batch.run()) throw Error('Invalid morph playback: ' + id)
      animated.set(id, batch.packet.slice(-size))
    }
  function* frames() {
    let offset = 0
    for (let i = 0; i < samples.length; i++) {
      const geometry = animated.size ? Object.assign(Object.create(null), meshes) : meshes
      const objects: IndexedModel['objects'] = Object.create(null)
      for (const id of selected) {
        objects[id] = {
          ...model.objects[id],
          matrix: Array.from(matrices.subarray(offset, offset + 16)),
        }
        const stream = animated.get(id)
        if (stream) {
          const base = meshes[objects[id].mesh]
          const width = base.positions.length
          const key = '@pose/' + id
          objects[id].mesh = key
          geometry[key] = {
            indices: base.indices,
            positions: Array.from(stream.subarray(i * width, (i + 1) * width)),
          }
        }
        offset += 16
      }
      yield { model: { meshes: geometry, objects } }
    }
  }
  return {
    samples,
    frames: frames(),
    pinIntervals(rules: { object: string; data: number[] }[], depth: number) {
      const { chunks, index } = packet([0, duration], rules.length, depth)
      const names = [...new Set(rules.map((r) => r.object))]
      appendShapes(chunks, model, names, index, morphs)
      for (const { object, data } of rules) chunks.push([names.indexOf(object), ...data])
      const batch = playbackPacket('pin_intervals_v1', chunks, module, 0)
      if (batch.run()) throw Error('Invalid continuous pin geometry or channels')
      return rules.map((_, i) => {
        const [code, a, b, time, errorMm, boundMm] = batch.packet.subarray(i * 6, i * 6 + 6)
        return {
          status:
            code > 0 ? ('clear' as const) : code < 0 ? ('violation' as const) : ('unresolved' as const),
          ...(code <= 0 && { interval: [a, b], ...(time >= 0 && { sample: time, errorMm, boundMm }) }),
        }
      })
    },
    gapIntervals(pairs: { first: string; second: string; min?: number; max?: number }[], depth: number) {
      const { chunks, index } = packet([0, duration], pairs.length, depth)
      const names = [...selected]
      return intervalPacket(chunks, model, names, index, pairs, module, morphs)
    },
    morphs,
    axis: 'seconds' as const,
    duration,
    hz: intervals / duration,
    module,
  }
}

type MorphTrack = {
  targets: Float32Array[]
  times: ArrayLike<number>
  values: ArrayLike<number>
  step: boolean
}
function appendMorph(chunks: ArrayLike<number>[], morph: MorphTrack) {
  chunks.push(...morph.targets, [morph.times.length, Number(morph.step)], morph.times, morph.values)
}
export const selfSweepOptions = z.strictObject({
  objects: z
    .array(name)
    .min(1)
    .max(128)
    .refine((a) => new Set(a).size === a.length, 'Choose distinct objects'),
  maxDepth: z.int().min(0).max(20).default(12),
})

export async function auditGlbSelfContact(
  bytes: Uint8Array,
  input: z.input<typeof selfSweepOptions>,
  module?: WebAssembly.Module,
) {
  const { objects, maxDepth } = selfSweepOptions.parse(input)
  const { model, morphs, duration, requireInvertibleScale } = await decodePlayback(
    bytes,
    new Set(objects),
    module,
    true,
  )
  requireInvertibleScale()
  const results = objects.map((object) => {
    const { positions, indices } = model.meshes[model.objects[object].mesh]
    const morph = morphs.get(object)
    const chunks: ArrayLike<number>[] = [
      [maxDepth, morph?.targets.length ?? 0, positions.length, indices.length],
      positions,
      indices,
    ]
    if (morph) appendMorph(chunks, morph)
    else chunks.push([1, 1, 0])
    const batch = playbackPacket('self_sweep_v1', chunks, module, 0)
    if (batch.run()) throw Error('Invalid self-contact mesh or motion exceeds sweep limits: ' + object)
    const [code, a, b, start, end, time] = batch.packet
    const status = code > 0 ? 'clear' : code === 0 ? 'unresolved' : b < 0 ? 'collapse' : 'contact'
    return {
      object,
      status,
      ...(code <= 0 && {
        interval: [start, end],
        ...(a >= 0 && { faces: b >= 0 ? [a, b] : [a] }),
        ...(time >= 0 && { sample: time }),
      }),
    }
  })
  return {
    passed: results.every((r) => r.status === 'clear'),
    maxDepth,
    duration,
    sha256: sha256(bytes),
    results,
  }
}

function appendShapes(
  chunks: ArrayLike<number>[],
  model: IndexedModel,
  names: string[],
  index: (name: string) => number,
  morphs?: Map<string, MorphTrack>,
) {
  const keys = [...new Set(names.map((name) => model.objects[name].mesh))]
  chunks.push([keys.length, names.length])
  for (const key of keys) {
    const { positions, indices } = model.meshes[key]
    chunks.push([positions.length, indices.length], positions, indices)
  }
  for (const name of names) {
    const morph = morphs?.get(name)
    chunks.push([index(name), keys.indexOf(model.objects[name].mesh), morph?.targets.length ?? 0])
    if (morph) appendMorph(chunks, morph)
  }
}
export function intervalPacket(
  chunks: ArrayLike<number>[],
  model: IndexedModel,
  names: string[],
  index: (name: string) => number,
  pairs: { first: string; second: string; min?: number; max?: number }[],
  module?: WebAssembly.Module,
  morphs?: Map<string, MorphTrack>,
) {
  appendShapes(chunks, model, names, index, morphs)
  for (const p of pairs)
    chunks.push([names.indexOf(p.first), names.indexOf(p.second), p.min ?? 0, p.max ?? -1])
  const size = 15 * pairs.length
  const batch = playbackPacket('gap_intervals_v1', chunks, module, size)
  if (batch.run()) throw Error('Invalid interval playback geometry or channels')
  return batch.packet.slice(0, size)
}

export function playbackGrid(keys: Set<number>, substeps: number) {
  const times = [0]
  for (const t of [...keys].sort((a, b) => a - b).slice(1)) {
    const start = times.at(-1)!
    for (let i = 1; i < substeps; i++) times.push(start + ((t - start) * i) / substeps)
    times.push(t)
  }
  const sampleIndex = new Map(times.map((t, i) => [t, i]))
  const at = (time: number) => sampleIndex.get(Math.fround(time))!
  return { times, at }
}

export async function auditGlbMotion(
  bytes: Uint8Array,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const options = schema.parse(input)
  const rules = rulesFor(options)
  const selected = new Set(rules.flatMap((r) => [r.object, ...(r.joints ?? [])]))
  const { duration, keys, packet, model, centerOf } = await decodePlayback(bytes, selected, module)
  // Match glTF FLOAT inputs and include contact boundaries even between keys.
  for (const { start, end } of [...options.contacts, ...options.excursions]) {
    const a = Math.fround(start),
      b = Math.fround(end)
    if (!(a < b && b <= duration)) throw Error('Window needs start < end within clip duration')
    keys.add(a)
    keys.add(b)
  }
  for (const point of options.waypoints) {
    const at = Math.fround(point.time)
    if (at > duration) throw Error('Waypoint exceeds clip duration')
    keys.add(at)
  }
  const count = (keys.size - 1) * options.substeps + 1
  if (count < 2 || count > 30001)
    throw new MotionSamplingError(
      'Playback needs 2–30001 samples and at most four million node and rule evaluations',
    )
  const { times, at } = playbackGrid(keys, options.substeps)
  const { chunks, index } = packet(times, rules.length, options.toleranceMm)
  const kinds = {
    link: 0,
    planted: 1,
    loop: 2,
    contact: 3,
    floor: 5,
    waypoint: 6,
    excursion: 8,
    projection: 9,
    bend: 10,
  }
  const points: number[][] = []
  const spans: number[][] = []
  const views: number[][] = []
  const bends: number[][] = []
  function vertexAt(object: string, vertex: number) {
    const { positions } = model.meshes[model.objects[object].mesh]
    const k = 3 * vertex
    if (k + 2 >= positions.length) throw Error('Invalid playback vertex on ' + object)
    return [positions[k], positions[k + 1], positions[k + 2]]
  }
  for (const r of rules) {
    if (r.bend) {
      const {
        joints: [a, , b],
        direction: [x, y, z],
        minMm,
      } = r.bend
      chunks.push([kinds.bend, index(r.object), bends.length, minMm])
      bends.push([index(a), index(b), x, z, -y])
      continue
    }
    if (r.excursion) {
      const { axis, vertex, minMm, maxMm, start, end } = r.excursion
      chunks.push([kinds.excursion, index(r.object), at(start), at(end)])
      const point = vertex === 'center' ? centerOf(r.object) : vertexAt(r.object, vertex)
      spans.push(['xyz'.indexOf(axis), ...point, minMm, maxMm])
      continue
    }
    if (r.projection) {
      const {
        vertices: [a, b],
        view: [x, y, z],
        minMm,
      } = r.projection
      chunks.push([kinds.projection, index(r.object), views.length, minMm])
      views.push([x, z, -y, ...vertexAt(r.object, a), ...vertexAt(r.object, b)])
      continue
    }
    if (r.kind === 'waypoint') {
      chunks.push([kinds.waypoint, index(r.object), at(r.time!), points.length])
      points.push(r.centerMm!)
      continue
    }
    const refs = r.kind === 'contact' ? [at(r.start!), at(r.end!)] : (r.joints?.map(index) ?? [0, 0])
    chunks.push([r.ground ? 4 : kinds[r.kind], index(r.object), ...refs])
  }
  chunks.push(...points, ...spans, ...views, ...bends)
  const output = play(chunks, module)
  let nextSpan = 4 * rules.length,
    nextView = nextSpan + 3 * spans.length,
    nextBend = nextView + views.length
  // Playback v2 returns independent peak-to-peak ranges in authoring axes.
  function excursionResult(axis: 'x' | 'y' | 'z') {
    const rangesMm = { x: output[nextSpan++], y: output[nextSpan++], z: output[nextSpan++] }
    return { rangesMm, excursionMm: rangesMm[axis] }
  }
  const results = rules.map((r, i) => {
    const [maxErrorMm, worstTime, failures, first] = output.subarray(i * 4, i * 4 + 4)
    return {
      ...r,
      ...(r.bend ? { minBendMm: output[nextBend++] } : {}),
      ...(r.projection ? { minProjectedMm: output[nextView++] } : {}),
      ...(r.excursion ? excursionResult(r.excursion.axis) : {}),
      maxErrorMm,
      worstTime,
      failures,
      firstFailure: failures ? first : null,
    }
  })
  return {
    sha256: sha256(bytes),
    duration: times.at(-1)!,
    sampleCount: count,
    toleranceMm: options.toleranceMm,
    passed: results.every((r) => !r.failures),
    results,
  }
}
