import { expandedParts } from './game/prefabs.js'
import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { extrusionTopology, shapeGeometry } from './modeling.js'
import { exportDirectory, root } from './workspace.js'
import type { Frame } from './types.js'

type CadMesh = Pick<Frame['model']['meshes'][string], 'positions' | 'indices'> & {
  faces?: number[][][]
  triangulatedSolid?: boolean
}

type Counts = { solids: number; surfaces: number; triangles: number }

export async function exportCad(
  { scene, model }: Frame,
  revision: number,
  format: 'step' | 'stl',
  material?: string,
) {
  if (format !== 'step' && format !== 'stl') throw Error('Expected step or stl')
  const meshes = new Map<string, CadMesh>()
  const { parts } = expandedParts(scene)
  const selected = Object.entries(model.objects).filter(
    ([, o]) => material === undefined || o.material === material,
  )
  // CAD has no band materials. Recover the original closed topology only
  // when the selected surfaces cover every span exactly once in one pose.
  const bands = new Map<string, string[]>()
  for (const [name, { matrix }] of selected) {
    const part = parts[name]
    if (!part?.sweepSpans) continue
    const key = JSON.stringify([part.asset, matrix])
    if (!bands.has(key)) bands.set(key, [])
    bands.get(key)!.push(name)
  }
  const complete = new Map<string, string>()
  const skip = new Set<string>()
  for (const group of bands.values()) {
    const asset = parts[group[0]].asset!
    const shape = scene.shapes?.[asset]
    if (shape?.kind !== 'sweep') continue
    group.sort((a, b) => parts[a].sweepSpans![0] - parts[b].sweepSpans![0])
    let cursor = 0
    for (const name of group) {
      const [from, to] = parts[name].sweepSpans!
      if (from !== cursor) {
        cursor = -1
        break
      }
      cursor = to
    }
    if (cursor !== shape.path.length - 1) continue
    const key = 'procedural-' + asset
    if (!meshes.has(key)) {
      const { positions, indices } = shapeGeometry(shape)
      meshes.set(key, { positions, indices, triangulatedSolid: true })
    }
    complete.set(group[0], key)
    for (const name of group.slice(1)) skip.add(name)
  }
  const objects = selected
    .filter(([name]) => !skip.has(name))
    .map(([name, instance]) => {
      const mesh = complete.get(name) ?? instance.mesh
      const { matrix } = instance
      const part = parts[name]
      if (!meshes.has(mesh)) {
        const { positions, indices } = model.meshes[mesh]
        const data: CadMesh = { positions, indices }
        if (
          format === 'step' &&
          part?.shape === 'procedural' &&
          part.asset &&
          mesh === 'procedural-' + part.asset
        ) {
          const profile = scene.shapes?.[part.asset]
          // Face indices still address the normalized vertices after normal splitting.
          if (profile?.kind === 'sweep' || profile?.kind === 'heightfield' || profile?.kind === 'loft')
            data.triangulatedSolid = true
          if (profile?.kind === 'extrude' || profile?.kind === 'plate')
            data.faces = extrusionTopology(profile).faces
        }
        meshes.set(mesh, data)
      }
      const shape = part && mesh === 'primitive-' + part.shape ? part.shape : undefined
      const torus =
        scene.generator === 'torus' && name === 'form' && mesh === 'form' ? scene.parameters : undefined
      return { mesh, matrix, shape, torus }
    })
  if (!objects.length) throw Error('No objects match material ' + material)
  const input = JSON.stringify({ objects, meshes: Object.fromEntries(meshes) })
  const folder = await exportDirectory(revision)
  const path = join(folder, 'model.' + format)
  try {
    const counts = await new Promise<Counts>((resolve, reject) => {
      const child = execFile(
        process.env.AGENTIC3D_PYTHON ||
          process.env.EXPLORATIUM_PYTHON ||
          join(root, '..', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
        [join(root, 'tools/cad.py'), path],
        (error, stdout) => {
          if (error) return reject(error)
          try {
            resolve(JSON.parse(stdout))
          } catch (err) {
            reject(err)
          }
        },
      )
      child
        .stdin!.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code !== 'EPIPE') reject(err)
        })
        .end(input)
    })
    return { revision, format, path, units: 'mm', material, objects: objects.length, ...counts }
  } catch (err) {
    await rm(folder, { recursive: true, force: true })
    throw err
  }
}
