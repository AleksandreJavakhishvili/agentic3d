import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { local } from './workspace.js'
import type { measure } from './render.js'
import type { Scene } from './types.js'
import type { Store } from './store.js'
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
export const renderIdPattern = /^r([1-9]\d*)-[a-zA-Z0-9_-]+$/

async function lookup(revision: number, id: string, committed?: string) {
  if (renderIdPattern.exec(id)?.[1] !== String(revision)) return
  if (id.startsWith('r' + revision + '-save-') && committed !== id) return
  const cached = cache.get(id)
  if (cached) return cached
  const raw = await readFile(join(folder, id, 'shot.json'), 'utf8').catch(() => null)
  if (!raw) return
  const shot = JSON.parse(raw)
  if (shot?.id !== id || shot.revision !== revision) return
  delete shot.previewHash
  delete shot.previewRecipe
  cache.set(id, shot)
  return shot as Shot
}

export async function shots(revision: number, store?: Store) {
  const entries = await readdir(folder, { withFileTypes: true }).catch((e) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const list: Shot[] = []
  const prefix = 'r' + revision + '-'
  const committed = entries.some((e) => e.name.startsWith(prefix + 'save-'))
    ? store?.deliveryId(revision)
    : undefined
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
    const shot = await lookup(revision, entry.name, committed)
    if (shot) list.push(shot)
  }
  return list.sort((a, b) => a.time - b.time)
}

export async function snapshot(
  store: Store,
  record: Pick<Summary, 'revision' | 'scene'>,
  renderId?: string,
) {
  if (!renderId) return { scene: record.scene, aspect: 4 / 3 }
  const saved = await savedShot(store, record.revision, renderId)
  return { scene: saved.scene, aspect: saved.width / saved.height }
}

export async function savedShot(store: Store, revision: number, renderId: string) {
  const saved = await lookup(revision, renderId, store.deliveryId(revision))
  if (!saved) throw Error('Unknown render for revision ' + revision)
  return saved
}
