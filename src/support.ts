import { Vector3 } from 'three'
import { z } from 'zod'
import { id } from './id.js'
import { meshPacket } from './mesh-packet.js'
import { fixedBatch } from './physics/rigid-runtime.js'
import { patch, evaluate } from './scene.js'
import { shiftedPosition } from './world-geometry.js'
import type { Frame, Scene } from './types.js'

export const footprintShape = {
  objects: z.array(id).min(1).max(64),
  planeZ: z.number().describe('World Z of an infinite horizontal support plane in mm'),
  tolerance: z.number().min(0).default(0.001),
}
export const supportShape = {
  ...footprintShape,
  loadXY: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('World XY of a vertical load, e.g. projected center of mass'),
  minMargin: z
    .number()
    .nonnegative()
    .optional()
    .describe(
      'With seat and loadXY, move the selected supports together in XY to achieve this edge margin in mm',
    ),
  seat: z
    .boolean()
    .default(false)
    .describe('Propose independent vertical translations of static parts and their descendants'),
}
const schema = z.strictObject(supportShape)
type Options = z.output<typeof schema>
type XY = [number, number]
function balance(polygon: XY[], load: XY, margin: number): XY {
  const batch = fixedBatch('support_balance_v1', 3 + 2 * polygon.length)
  batch.packet.set([...load, margin, ...polygon.flat()])
  const code = batch.run()
  if (code === -2) throw Error('Requested margin exceeds the available footprint')
  if (code !== 0) throw Error('Invalid support polygon')
  return [batch.packet[0], batch.packet[1]]
}

// Allow for roundoff when a transformed mesh lies exactly on the plane.
export function supportState(clearance: number, tolerance: number) {
  const band = tolerance + 1e-9
  return clearance > band ? 'floating' : clearance < -band ? 'embedded' : 'contact'
}

export function measureSupport(
  { model }: Pick<Frame, 'model'>,
  { objects, planeZ, tolerance, loadXY }: Omit<Options, 'seat' | 'minMargin'>,
  polygonLimit = 256,
  module?: WebAssembly.Module,
  normalN?: number,
  limits?: Record<string, number>,
  includePatches = false,
) {
  if (!Number.isInteger(polygonLimit) || polygonLimit < 0 || polygonLimit > 4096)
    throw Error('Invalid polygon limit')
  let corners = 0
  for (const name of objects) {
    if (!Object.hasOwn(model.objects, name)) throw Error('Unknown object ' + name)
    corners += model.meshes[model.objects[name].mesh].indices.length
    if (corners > 1500000) throw Error('Support check exceeds 500000 triangles')
  }
  const sharing = normalN !== undefined && normalN > 0 && !!loadXY
  const caps =
    sharing && (limits || includePatches)
      ? objects.map((name) => Math.min(1, (limits?.[name] ?? normalN) / normalN))
      : undefined
  const offset = 7 + objects.length
  const patchOutput = includePatches && !!caps
  const start = offset + (sharing ? 1 + 5 * objects.length : 0) + Number(!!caps)
  const batch = meshPacket(model, objects, {
    kernel: 'support_v1',
    prefix: [
      planeZ,
      tolerance,
      patchOutput ? 4 : caps ? 3 : sharing ? 2 : Number(!!loadXY),
      ...(loadXY ?? [0, 0]),
      polygonLimit,
    ],
    suffix: caps,
    minSize: start + 2 * polygonLimit + (patchOutput ? objects.length + 1024 : 0),
    module,
  })
  if (batch.run() !== 0) throw Error('Invalid support geometry')
  const out = batch.packet
  const vertices = out[0]
  const point = (offset: number): XY => [out[offset], out[offset + 1]]
  const parts = objects.map((name, i) => {
    const clearance = out[7 + i]
    return { name, clearance, state: supportState(clearance, tolerance) }
  })
  const reactions =
    sharing && out[offset] === 1
      ? objects.map((object, i) => {
          const j = offset + 1 + 5 * i
          const [low, high, fraction] = out.subarray(j, j + 3)
          return {
            object,
            ...(limits?.[object] !== undefined && {
              limitN: limits[object],
              overload:
                low > caps![i] + 1e-12 ? 'unavoidable' : high > caps![i] + 1e-12 ? 'possible' : 'none',
            }),
            minN: low * normalN,
            maxN: high * normalN,
            exampleN: fraction * normalN,
            centerXY: fraction > 0 ? point(j + 3) : null,
          }
        })
      : undefined
  let cursor = start
  const patches =
    patchOutput && reactions
      ? objects.map((object, i) => {
          const length = out[cursor++]
          const points = Array.from({ length }, (_, k) => point(cursor + 2 * k))
          cursor += length * 2
          return { object, points, cap: caps[i] }
        })
      : undefined
  const limitingEdgeXY: [XY, XY] | undefined = loadXY && vertices >= 3 ? [point(3), point(5)] : undefined
  return {
    parts,
    patches,
    ...(sharing && { reactions, unresolved: out[offset] === -1 }),
    ...(caps && { capacityCode: out[start - 1] }),
    allSeated: parts.every((p) => p.state === 'contact'),
    areaMm2: out[1],
    ...(limitingEdgeXY && { limitingEdgeXY }),
    vertices,
    polygonXY:
      vertices <= polygonLimit
        ? Array.from({ length: vertices }, (_, i) => point(cursor + 2 * i))
        : undefined,
    marginMm: limitingEdgeXY ? out[2] : null,
  }
}

// Decoded playback shares immutable rigid meshes across frames and replaces
// morph meshes per pose. Retain only the preceding footprint within this audit.
// Per-part load allocation needs the individual patches and uses measureSupport.
export function playbackFootprint(
  { objects, planeZ, tolerance }: Pick<Options, 'objects' | 'planeZ' | 'tolerance'>,
  limit: number,
  module?: WebAssembly.Module,
) {
  type Model = Frame['model']
  let previous: Model | undefined
  let footprint: ReturnType<typeof measureSupport>
  let batch: ReturnType<typeof fixedBatch> | undefined
  function unchanged(before: Model, after: Model) {
    for (const name of objects) {
      const a = before.objects[name]
      const b = after.objects[name]
      if (!b || before.meshes[a.mesh] !== after.meshes[b.mesh]) return false
      for (let i = 0; i < 16; i++) if (a.matrix[i] !== b.matrix[i]) return false
    }
    return true
  }
  return (frame: Pick<Frame, 'model'>, loadXY: XY | undefined): ReturnType<typeof measureSupport> => {
    if (!previous || !unchanged(previous, frame.model)) {
      footprint = measureSupport(frame, { objects, planeZ, tolerance, loadXY }, limit, module)
      previous = footprint.polygonXY ? frame.model : undefined
      batch = undefined
      return footprint
    }
    if (!loadXY || footprint.vertices < 3) {
      const { limitingEdgeXY, ...geometry } = footprint
      return { ...geometry, marginMm: null }
    }
    if (!batch) {
      batch = fixedBatch('support_margin_v1', 5 + 2 * footprint.vertices, module)
      batch.packet.set(footprint.polygonXY!.flat(), 5)
    }
    batch.packet.set(loadXY)
    if (batch.run() !== 0) throw Error('Invalid support margin')
    const p = batch.packet
    return {
      ...footprint,
      marginMm: p[0],
      limitingEdgeXY: [
        [p[1], p[2]],
        [p[3], p[4]],
      ],
    }
  }
}

export function support(
  frame: Frame,
  args: Options,
  source: Scene,
  temporary?: Parameters<typeof patch>[1],
) {
  if (new Set(args.objects).size !== args.objects.length) throw Error('Select distinct support objects')
  const { minMargin, loadXY } = args
  if (minMargin !== undefined && (!loadXY || !args.seat))
    throw Error('minMargin requires seat and loadXY')
  const report = measureSupport(frame, args)
  if (!args.seat) return { ...report, fit: undefined }
  function trial([x, y]: XY) {
    const parts = { ...temporary?.parts }
    for (const { name, clearance } of report.parts) {
      for (let p = frame.scene.parts?.[name]?.parent; p; p = frame.scene.parts?.[p]?.parent)
        if (args.objects.includes(p)) throw Error('Select independent parts without selected ancestors')
      parts[name] = {
        ...parts[name],
        position: shiftedPosition(frame, name, new Vector3(x, y, -clearance)),
      }
    }
    const changes = { ...temporary, parts }
    const verified = measureSupport(evaluate(patch(source, changes)), args)
    return { changes, verified }
  }
  let shiftXY: XY = [0, 0]
  let fit = trial(shiftXY)
  if (minMargin !== undefined && loadXY) {
    const { polygonXY, marginMm } = fit.verified
    if (marginMm === null) throw Error('Margin requires a nonzero support area')
    if (marginMm < minMargin) {
      if (!polygonXY) throw Error('Margin correction requires at most 256 hull vertices')
      shiftXY = balance(polygonXY, loadXY, minMargin)
      fit = trial(shiftXY)
      if (fit.verified.marginMm === null || fit.verified.marginMm < minMargin - 1e-8)
        throw Error('Could not verify requested margin')
    }
  }
  if (!fit.verified.allSeated || fit.verified.parts.some((p) => Math.abs(p.clearance) > 1e-8))
    throw Error('Could not verify seat positions')
  return { ...report, fit: { ...fit, shiftXY } }
}
