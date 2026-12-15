import { bakeSettings } from './glb-motion.js'
import { encodeGlb, glb, type ExportOptions } from './glb.js'
export { glb }
import { writeFile } from 'node:fs/promises'
import { sha256 as hash } from './digest.js'
import pkg from '../package.json' with { type: 'json' }
import { join } from 'node:path'
import { exportDirectory } from './workspace.js'
import type { Frame } from './types.js'
export async function exportProject(
  frame: Frame,
  revision: number,
  options: ExportOptions & { renderId?: string } = {},
) {
  const folder = await exportDirectory(revision)
  const asset = join(folder, 'model.glb'),
    project = join(folder, 'scene.json'),
    manifest = join(folder, 'manifest.json')
  const source = JSON.stringify(frame.scene, null, 2)
  const { bytes: binary, product } = await encodeGlb(frame, options)
  const inventory = {
    version: 1,
    engine: pkg.version,
    revision,
    generator: frame.scene.generator,
    renderId: options.renderId,
    replay: options.replay,
    simulation: options.simulation,
    motion: options.motion ? bakeSettings(frame.scene, options.motion, options) : undefined,
    product,
    shot:
      product || options.shot === false
        ? false
        : {
            aspect: options.aspect ?? 4 / 3,
            panels: Object.keys(frame.scene.lights).length,
            proxy: 'spot',
          },
    sha256: { 'scene.json': hash(source), 'model.glb': hash(binary) },
    meshes: Object.fromEntries(
      Object.entries(frame.model.meshes).map(([key, g]) => [key, hash(JSON.stringify(g))]),
    ),
  }
  await Promise.all([
    writeFile(asset, binary),
    writeFile(project, source),
    writeFile(manifest, JSON.stringify(inventory, null, 2)),
  ])
  return { revision, asset, project, manifest }
}

export async function compileGlb(frame: Frame, options: ExportOptions = {}) {
  const { bytes, product } = await encodeGlb(frame, options)
  const asset = join(await exportDirectory(), 'model.glb')
  await writeFile(asset, bytes)
  return {
    ...(options.motion ? { motion: bakeSettings(frame.scene, options.motion, options) } : {}),
    asset,
    bytes: bytes.length,
    ...(product && { product }),
    instances: product?.instances ?? Object.keys(frame.model.objects).length,
    meshes: product?.meshes ?? Object.keys(frame.model.meshes).length,
  }
}
