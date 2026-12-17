import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { local } from './workspace.js'
import type { measure } from './render.js'
import type { Scene } from './types.js'
export const folder = join(local, 'renders')
export type Shot = {
  id: string
  revision: number
  scene: Scene
  label: string
  width: number
  height: number
  backend: string
  elapsedMs: number
  reusedRadiance?: boolean
  metrics: ReturnType<typeof measure>
  sampler?: 'random' | 'progressive' | 'split'
  sampleSeed?: number
  samples: number
  time: number
}
export type Summary = { revision: number; scene: Scene; shots: Shot[] }
const cache = new Map<string, Shot>()
export async function shots(revision: number) {
  const ids = (await readdir(folder).catch((e) => {
    if (e.code === 'ENOENT') return []
    throw e
  })) as string[]
  const list: Shot[] = []
  for (const id of ids) {
    if (!id.startsWith('r' + revision + '-')) continue
    if (!cache.has(id)) {
      const raw = await readFile(join(folder, id, 'shot.json'), 'utf8').catch(() => null)
      if (!raw) continue
      cache.set(id, JSON.parse(raw))
    }
    list.push(cache.get(id)!)
  }
  return list.sort((a, b) => a.time - b.time)
}

export async function snapshot(record: Pick<Summary, 'revision' | 'scene'>, renderId?: string) {
  if (!renderId) return { scene: record.scene, aspect: 4 / 3 }
  const saved = await savedShot(record.revision, renderId)
  return { scene: saved.scene, aspect: saved.width / saved.height }
}

export async function savedShot(revision: number, renderId: string) {
  const saved = (await shots(revision)).find((s) => s.id === renderId)
  if (!saved) throw Error('Unknown render for revision ' + revision)
  return saved
}
