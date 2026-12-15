import { supportState, supportShape, measureSupport } from './support.js'
import { z } from 'zod'
import { id } from './id.js'
import { expandedParts } from './game/prefabs.js'
import { meshPacket } from './mesh-packet.js'
import { evaluate, patch } from './scene.js'
import type { Frame, Scene } from './types.js'

const selection = z.array(id).min(1).max(2048).optional()
export const groundShape = {
  requireContacts: supportShape.objects
    .optional()
    .describe('Evaluated objects that must each touch the plane after translation'),
  floor: id.optional().describe('Stationary unrotated root box supporting the entire selection'),
  planeZ: z.number().optional().describe('Infinite horizontal plane in world mm instead of a floor box'),
  parts: selection.describe('Selected top-level authored parts including descendants'),
  instances: selection.describe('Selected prefab instances including descendants'),
  loadXY: supportShape.loadXY,
  tolerance: supportShape.tolerance.describe('Allowed absolute clearance in mm'),
}
const spec = z.strictObject(groundShape)
export type GroundOptions = z.input<typeof spec>
type Position = [number, number, number]

function offsets(
  frame: Frame,
  names: string[],
  planeZ: number,
  tolerance: number,
  floor?: string,
  module?: WebAssembly.Module,
) {
  const batch = meshPacket(frame.model, names, { kernel: 'mesh_extents_v1', module })
  if (batch.run() !== 0) throw Error('Invalid assembly geometry')
  const extents = batch.packet
  const box = floor ? frame.scene.parts![floor] : undefined
  let clearance = Infinity
  const lowest = names.map((name, i) => {
    const k = i * 8
    if (box)
      for (const axis of [0, 1]) {
        const radius = box.dimensions[axis] / 2 + 1e-9
        if (
          extents[k + axis] < box.position[axis] - radius ||
          extents[k + 3 + axis] > box.position[axis] + radius
        )
          throw Error('Assembly extends beyond floor box at ' + name)
      }
    const gap = extents[k + 2] - planeZ
    clearance = Math.min(clearance, gap)
    return { name, clearance: gap, point: [extents[k + 6], extents[k + 7], extents[k + 2]] as Position }
  })
  const contacts = lowest.filter((p) => supportState(p.clearance - clearance, tolerance) === 'contact')
  return {
    contacts: lowest
      .filter((p) => supportState(p.clearance, tolerance) === 'contact')
      .map((p) => p.name),
    summary: {
      clearance,
      state: supportState(clearance, tolerance),
      embedded: lowest.filter((p) => supportState(p.clearance, tolerance) === 'embedded').length,
      lowestCount: contacts.length,
      lowest: contacts.slice(0, 16),
    },
  }
}

// One translation preserves inter-part distances. Only roots receive edits.
// Re-evaluate the candidate against actual indexed triangles before publishing.
export function groundAssembly(source: Frame, args: GroundOptions, module?: WebAssembly.Module) {
  const { scene } = source
  if (scene.generator !== 'assembly' || scene.animation || scene.physics || scene.game)
    throw Error('Grounding requires a static assembly')
  const { floor, planeZ, tolerance, loadXY, parts, instances } = spec.parse(args)
  if ((floor === undefined) === (planeZ === undefined)) throw Error('Choose exactly one floor or planeZ')
  const box = floor ? scene.parts?.[floor] : undefined
  if (floor && (!box || box.shape !== 'box' || box.parent || box.rotation?.some((v) => v !== 0)))
    throw Error('Floor must be an unrotated root box')
  const height = box ? box.position[2] + box.dimensions[2] / 2 : planeZ!
  const all = !parts && !instances
  const roots = new Set(
    parts ??
      (all
        ? Object.keys(scene.parts ?? {}).filter((name) => name !== floor && !scene.parts![name].parent)
        : []),
  )
  const copies = new Set(instances ?? (all ? Object.keys(scene.instances ?? {}) : []))
  for (const name of roots) {
    const part = scene.parts?.[name]
    if (!part || part.parent || name === floor) throw Error('Expected a movable root part: ' + name)
  }
  for (const name of copies) if (!scene.instances?.[name]) throw Error('Unknown instance ' + name)
  const layout = expandedParts(scene)
  const names = Object.keys(layout.parts).filter((name) => {
    let root = name
    while (layout.parts[root].parent) root = layout.parts[root].parent!
    const placement = layout.targets(root).placement
    return placement ? copies.has(placement.slice('instances.'.length)) : roots.has(root)
  })
  if (!names.length) throw Error('No objects selected for grounding')
  const measure = (frame: Frame) => offsets(frame, names, height, tolerance, floor, module)
  const original = measure(source)
  const before = original.summary
  const deltaZ = before.state === 'contact' ? 0 : -before.clearance
  const moves = (keys: Set<string>, items: Record<string, { position: Position }>) =>
    Object.fromEntries(
      [...keys].map((name) => {
        const [x, y, z] = items[name].position
        return [name, { position: [x, y, z + deltaZ] as Position }]
      }),
    )
  const changes =
    deltaZ === 0
      ? {}
      : {
          ...(roots.size && { parts: moves(roots, scene.parts!) }),
          ...(copies.size && { instances: moves(copies, scene.instances!) }),
        }
  const frame = deltaZ === 0 ? source : evaluate(patch(scene, changes))
  const { summary: verified, contacts } = deltaZ === 0 ? original : measure(frame)
  if (verified.state !== 'contact') throw Error('Could not verify assembly placement')
  const required = args.requireContacts
  if (required) {
    const seated = new Set(contacts)
    for (const name of required) {
      if (!names.includes(name)) throw Error('Required contact outside grounding selection: ' + name)
      if (!seated.has(name)) throw Error('Required contact still floating: ' + name)
    }
  }
  function footprint(loadXY: [number, number]) {
    const { areaMm2, vertices, marginMm, limitingEdgeXY } = measureSupport(
      frame,
      { objects: contacts, planeZ: height, tolerance, loadXY },
      0,
      module,
    )
    return { loadXY, areaMm2, vertices, marginMm, limitingEdgeXY }
  }
  return {
    frame,
    changes,
    report: {
      planeZ: height,
      tolerance,
      objects: names.length,
      deltaZ,
      before,
      verified,
      ...(required && { verifiedContacts: required }),
      ...(loadXY && { footprint: footprint(loadXY) }),
    },
  }
}
