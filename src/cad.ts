import { expandedParts } from './game/prefabs.js'
import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { extrusionTopology } from './modeling.js'
import { exportDirectory, root } from './workspace.js'
import type { Frame } from './types.js'

type CadMesh = Pick<Frame['model']['meshes'][string], 'positions' | 'indices'> & {
  faces?: number[][][]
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
  const objects = Object.entries(model.objects)
    .filter(([, o]) => material === undefined || o.material === material)
    .map(([name, { mesh, matrix }]) => {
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
          if (profile?.kind === 'extrude') data.faces = extrusionTopology(profile).faces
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
