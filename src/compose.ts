import { writeAsset } from './product-review.js'
import { encodeGlb } from './glb.js'
import type { ProductOptions } from './product.js'
import { groundAssembly, type GroundOptions } from './ground.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { id, sceneSchema } from './schema.js'
import { shapeSchema, sweepPlacement, type SweepCaps } from './modeling.js'
import { assetPlacement } from './assets.js'
import { blendGeometry } from './blend.js'
import { evaluate } from './scene.js'
import { traceMetered, type meterSchema } from './metering.js'
import { traceImage, type TraceOptions } from './tracer.js'
import type { Scene, Material } from './types.js'

type XYZ = [number, number, number]
type Lens = Pick<Scene['camera'], 'aperture' | 'focusDistance'>
type Shape = 'box' | 'sphere' | 'cone' | 'cylinder' | z.input<typeof shapeSchema>
export function compose(name: string) {
  const materials: Scene['materials'] = Object.create(null)
  const parts: NonNullable<Scene['parts']> = Object.create(null)
  const shapes: NonNullable<Scene['shapes']> = Object.create(null)
  const panels: Scene['lights'][string][] = []
  let next = 0
  function mat(
    key: string,
    color: string,
    roughness = 0.4,
    kind: Material['kind'] = 'matte',
    grain?: Material['grain'],
  ) {
    key = id.parse(key.trim().replace(/\s+/g, '_'))
    if (materials[key]) throw Error('Duplicate material ' + key)
    materials[key] = { color, roughness, kind, ...(grain ? { grain } : {}) }
    return key
  }
  function add(shape: Shape, material: string, position: XYZ, dimensions: XYZ, rotation?: XYZ) {
    const key = 'part' + ++next
    if (typeof shape === 'string') parts[key] = { shape, material, position, dimensions, rotation }
    else {
      shapes[key] = shapeSchema.parse(shape)
      parts[key] = { shape: 'procedural', asset: key, material, position, dimensions, rotation }
    }
    return key
  }
  // Requested fillet is an upper bound. Keep a small flat strip between
  // opposite fillets to preserve the indexed topology at the limit.
  function box(material: string, position: XYZ, size: XYZ, maxRadius: number, rotation?: XYZ) {
    const radius = Math.min(maxRadius, Math.min(...size) * 0.499)
    if (radius === 0) return add('box', material, position, size, rotation)
    return add({ kind: 'roundedBox', size, radius }, material, position, size, rotation)
  }
  function sweep(path: XYZ[], radius: number | number[], caps?: SweepCaps) {
    const shape = shapeSchema.parse({
      kind: 'sweep',
      ...(caps && { caps }),
      path,
      radius: typeof radius === 'number' ? radius : radius.map((r) => [r, r]),
    })
    if (shape.kind !== 'sweep') throw Error('Expected sweep')
    return shape
  }
  function tube(material: string, path: XYZ[], radius: number | number[], caps?: SweepCaps) {
    const shape = sweep(path, radius, caps)
    const { position, dimensions } = sweepPlacement(shape)
    return add(shape, material, position, dimensions)
  }
  function bandedTube(materials: string[], path: XYZ[], radius: number | number[], caps?: SweepCaps) {
    const shape = sweep(path, radius, caps)
    if (materials.length !== path.length - 1) throw Error('Expected one material per path span')
    const placement = sweepPlacement(shape)
    const asset = 'part' + (next + 1)
    shapes[asset] = shape
    const keys: string[] = []
    for (let start = 0; start < materials.length;) {
      let end = start + 1
      while (end < materials.length && materials[end] === materials[start]) end++
      const key = 'part' + ++next
      parts[key] = {
        shape: 'procedural',
        asset,
        material: materials[start],
        ...placement,
        sweepSpans: [start, end],
      }
      keys.push(key)
      start = end
    }
    return keys
  }
  function skin(
    material: string,
    paths: [number, number, number, number][][],
    smooth = 0,
    resolution = 48,
  ) {
    const strokes = paths.flatMap((path) => {
      if (!path.length) throw Error('Empty skin path')
      return path.slice(path.length === 1 ? 0 : 1).map(([x, y, z, endRadius], i) => {
        const [a, b, c, radius] = path[i]
        return { start: [a, b, c], end: [x, y, z], radius, endRadius }
      })
    })
    const shape = shapeSchema.parse({ kind: 'blend', strokes, smooth, resolution })
    if (shape.kind !== 'blend') throw Error('Expected blend')
    const { position, dimensions } = assetPlacement(blendGeometry(shape).positions)
    return add(shape, material, position, dimensions)
  }
  function light(position: XYZ, size: number, power: number, color = '#ffffff', target?: XYZ) {
    panels.push({ position, size, power, color, target })
  }
  function scene(eye: XYZ, target: XYZ, span: number, lens?: Lens) {
    const lights = Object.fromEntries(
      panels.map((p, i) => ['light' + i, { ...p, target: p.target ?? target }]),
    )
    return sceneSchema.parse({
      version: 1,
      name,
      generator: 'assembly',
      parameters: {},
      materials,
      shapes,
      parts,
      camera: { ...lens, eye, target, span },
      lights,
      exposure: 0,
    })
  }
  async function save(
    eye: XYZ,
    target: XYZ,
    span: number,
    options: Partial<TraceOptions> & {
      lens?: Lens
      product?: ProductOptions
      ground?: GroundOptions
      exposure?: number
      autoExposure?: boolean | z.input<typeof meterSchema>
    } = {},
    dir = '.',
  ) {
    const { product, ground, autoExposure, exposure: fixedExposure, lens, ...render } = options
    if (autoExposure && fixedExposure !== undefined)
      throw Error('Choose either fixed exposure in stops or autoExposure')
    const project = scene(eye, target, span, lens)
    if (fixedExposure !== undefined) project.exposure = sceneSchema.shape.exposure.parse(fixedExposure)
    const initial = evaluate(project)
    const placement = ground ? groundAssembly(initial, ground) : undefined
    const frame = placement?.frame ?? initial
    const asset = product ? await encodeGlb(frame, { product }) : undefined
    const settings: TraceOptions = {
      width: 1024,
      height: 1024,
      samples: 64,
      backend: 'auto',
      denoise: true,
      toneMapping: 'filmic',
      sampler: 'progressive',
      ...render,
    }
    const shot = autoExposure
      ? await traceMetered(frame, settings, autoExposure === true ? {} : autoExposure)
      : { ...(await traceImage(frame, settings)), exposure: frame.scene.exposure }
    const { exposure } = shot
    const review = asset ? await writeAsset(join(dir, 'product.glb'), asset.bytes, product?.review) : {}
    await writeFile(join(dir, 'scene.json'), JSON.stringify({ ...frame.scene, exposure }))
    await writeFile(join(dir, 'result.png'), shot.png)
    return {
      ...review,
      ...(asset && { product: asset.product }),
      ...(placement && { ground: placement.report }),
      backend: shot.backend,
      elapsedMs: shot.elapsedMs,
      exposure,
      ...('baseline' in shot
        ? { metrics: shot.metrics, baseline: shot.baseline, excludedBackdrop: shot.excludedBackdrop }
        : {}),
    }
  }
  return { mat, add, box, tube, bandedTube, skin, light, scene, save }
}
