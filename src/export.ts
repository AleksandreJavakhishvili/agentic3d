import { glb, type ExportOptions } from './glb.js'
export { glb }
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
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
  const binary = await glb(frame, options)
  const hash = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
  const inventory = {
    version: 1,
    engine: pkg.version,
    revision,
    generator: frame.scene.generator,
    renderId: options.renderId,
    shot:
      options.shot === false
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
  const bytes = await glb(frame, options)
  const asset = join(await exportDirectory(), 'model.glb')
  await writeFile(asset, bytes)
  return {
    asset,
    bytes: bytes.length,
    instances: Object.keys(frame.model.objects).length,
    meshes: Object.keys(frame.model.meshes).length,
  }
}
