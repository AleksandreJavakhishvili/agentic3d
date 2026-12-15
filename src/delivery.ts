import { verifyProduct } from './product-audit.js'
import { exportDirectory } from './workspace.js'
import { z } from 'zod'
import { sha256 } from './digest.js'
import { sceneSchema, type patchSchema } from './schema.js'
import type { Scene } from './types.js'
import { evaluate } from './scene.js'
import { traceMetered, meterSchema } from './metering.js'
import { traceImage, qualityShape, renderDimensions } from './tracer.js'
import { productSchema } from './product.js'
import { groundAssembly, groundShape } from './ground.js'
import { writeAsset } from './product-review.js'
import { encodeGlb } from './glb.js'
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

export const deliveryShape = {
  ...qualityShape,
  denoise: qualityShape.denoise.default(true),
  toneMapping: qualityShape.toneMapping.default('filmic'),
  sampler: qualityShape.sampler.default('progressive'),
  width: renderDimensions.width.default(1024),
  height: renderDimensions.height.default(1024),
  samples: renderDimensions.samples.default(64),
  exposure: sceneSchema.shape.exposure.optional(),
  autoExposure: z.union([z.boolean(), meterSchema]).optional(),
  ground: z.strictObject(groundShape).optional(),
  product: productSchema.optional(),
}
const schema = z.strictObject(deliveryShape)
export type DeliveryOptions = z.input<typeof schema>

export async function saveScene(source: Scene, options: DeliveryOptions, dir: string) {
  return writeScene(source, schema.parse(options), dir)
}

async function writeScene(source: Scene, options: z.output<typeof schema>, dir: string) {
  const { product, ground, autoExposure, exposure: fixedExposure, ...render } = options
  if (autoExposure && fixedExposure !== undefined)
    throw Error('Choose either fixed exposure in stops or autoExposure')
  const project = { ...source }
  if (fixedExposure !== undefined) project.exposure = fixedExposure
  for (const name of ground?.requireContacts ?? []) {
    if ((product?.include && !product.include.includes(name)) || product?.exclude?.includes(name))
      throw Error('Required contact omitted from product: ' + name)
  }
  const initial = evaluate(project)
  const placement = ground ? groundAssembly(initial, ground) : undefined
  const frame = placement?.frame ?? initial
  const asset = product ? await encodeGlb(frame, { product }) : undefined
  const audit =
    asset?.product && (await verifyProduct(asset.bytes, frame.model, asset.product, placement?.report))
  const shot = autoExposure
    ? await traceMetered(frame, render, autoExposure === true ? {} : autoExposure)
    : { ...(await traceImage(frame, render)), exposure: frame.scene.exposure }
  const { exposure } = shot
  const review = asset ? await writeAsset(join(dir, 'product.glb'), asset.bytes, product?.review) : {}
  const json = JSON.stringify({ ...frame.scene, exposure })
  await writeFile(join(dir, 'scene.json'), json)
  await writeFile(join(dir, 'result.png'), shot.png)
  return {
    ...review,
    sha256: {
      'scene.json': sha256(json),
      'result.png': sha256(shot.png),
      ...(asset && { 'product.glb': sha256(asset.bytes) }),
    },
    ...(asset && { product: asset.product, audit }),
    ...(placement && { ground: placement.report }),
    backend: shot.backend,
    elapsedMs: shot.elapsedMs,
    exposure,
    ...('baseline' in shot
      ? { metrics: shot.metrics, baseline: shot.baseline, excludedBackdrop: shot.excludedBackdrop }
      : {}),
  }
}

export async function deliverProduct(
  scene: Scene,
  revision: number,
  options: z.output<typeof schema>,
  changes?: z.output<typeof patchSchema>,
) {
  if (scene.animation || scene.physics || scene.game)
    throw Error('Product delivery requires a static scene. Use export for motion.')
  const product = { ...options.product }
  const floor = options.ground?.floor
  if (floor && !product.include && !product.exclude) product.exclude = [floor]
  const folder = await exportDirectory(revision)
  try {
    const result = await writeScene(scene, { ...options, product }, folder)
    const request = { revision, changes, ...options, product, backend: result.backend }
    const manifest = join(folder, 'delivery.json')
    await writeFile(
      manifest,
      JSON.stringify({ request, ...result, review: result.review ? 'review.html' : undefined }, null, 2),
    )
    return { revision, folder, manifest, ...result }
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}
