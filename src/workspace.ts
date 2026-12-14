import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp } from 'node:fs/promises'

export const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const local = resolve(
  process.env.AGENTIC3D_HOME || process.env.EXPLORATIUM_HOME || join(root, '.local'),
)
export async function exportDirectory(revision?: number) {
  const base = join(local, 'exports')
  await mkdir(base, { recursive: true })
  return mkdtemp(join(base, revision === undefined ? 'compile-' : 'r' + revision + '-'))
}
