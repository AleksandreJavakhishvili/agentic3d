import { isDeepStrictEqual as equal } from 'node:util'
import type { z } from 'zod'
import type { patchSchema } from './schema.js'
import type { Scene } from './types.js'
import { evaluate, patch, patchDepth } from './scene.js'
import { sha256 } from './digest.js'
import type { Store } from './store.js'

type Patch = z.infer<typeof patchSchema>
type Change = { path: string; kind: 'added' | 'removed' | 'changed'; before?: unknown; after?: unknown }
type Page = { offset: number; limit: number }
const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1')
const object = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)
function hasEntry(value: unknown, name: string) {
  return object(value) && Object.hasOwn(value, name)
}
function compact(value: unknown) {
  if (value === undefined) return undefined
  const json = JSON.stringify(value)
  const bytes = Buffer.byteLength(json)
  return bytes <= 512 ? value : { bytes, sha256: sha256(json) }
}

// Keep vectors, tracks and buffers atomic. Do not hash values outside this page.
function diff(before: Scene, after: Scene, { offset, limit }: Page) {
  const changes: Change[] = []
  let total = 0
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b) return
    if (object(a) && object(b)) {
      for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
        visit(
          Object.hasOwn(a, key) ? a[key] : undefined,
          Object.hasOwn(b, key) ? b[key] : undefined,
          path + '/' + pointer(key),
        )
      }
      return
    }
    if (equal(a, b)) return
    const index = total++
    if (index < offset || changes.length >= limit) return
    changes.push({
      path,
      kind: a === undefined ? 'added' : b === undefined ? 'removed' : 'changed',
      ...(a !== undefined && { before: compact(a) }),
      ...(b !== undefined && { after: compact(b) }),
    })
  }
  visit(before, after, '')
  return { total, offset, changes }
}

export function compareRevisions(store: Store, base: number, revision: number | undefined, page: Page) {
  const current = store.get(revision)
  const original = base === current.revision ? current : store.get(base)
  return { base, revision: current.revision, ...diff(original.scene, current.scene, page) }
}

// Check the actual write set, including explicit writes of the old value.
// Replacements are atomic, while field patches on existing objects can commute.
function conflicts(original: Scene, current: Scene, desired: Scene, changes: Patch) {
  const paths = new Set<string>()
  function check(parts: string[]) {
    function read(scene: Scene) {
      let value: unknown = scene
      for (const key of parts)
        value = object(value) && Object.hasOwn(value, key) ? value[key] : undefined
      return value
    }
    const latest = read(current)
    if (!equal(latest, read(original)) && !equal(latest, read(desired)))
      paths.add('/' + parts.map(pointer).join('/'))
  }
  if (original.generator !== current.generator) paths.add('/generator')
  for (const [group, value] of Object.entries(changes)) {
    if (
      group === 'subdivision' ||
      group === 'assets' ||
      group === 'recomputeNormals' ||
      group === 'capBoundaries'
    ) {
      for (const id of Object.keys(value ?? {})) {
        check(['assets', id])
        check(['subdivision', id])
      }
    } else if (patchDepth(group) === 2) {
      const key = group as keyof Scene
      for (const [name, entry] of Object.entries(value ?? {})) {
        if (!entry || !hasEntry(original[key], name) || !hasEntry(current[key], name))
          check([group, name])
        else for (const key of Object.keys(entry)) check([group, name, key])
      }
    } else if (patchDepth(group) === 1) {
      for (const key of Object.keys(value ?? {})) check([group, key])
    } else check([group])
  }
  return [...paths].sort()
}

export function reviewEdit(store: Store, base: number, changes: Patch, page: Page) {
  const current = store.get()
  const same = current.revision === base
  const original = same ? current : store.get(base)
  const desired = evaluate(patch(original.scene, changes)).scene
  const collisions = same ? [] : conflicts(original.scene, current.scene, desired, changes)
  const report = {
    base,
    revision: current.revision,
    conflictCount: collisions.length,
    conflicts: collisions.slice(0, 100),
  }
  // Never report an invalid replay as applicable, even with disjoint paths.
  let candidate: Scene
  try {
    candidate = same ? desired : evaluate(patch(current.scene, changes)).scene
  } catch (error) {
    return {
      ...report,
      canApply: false,
      error: error instanceof Error ? error.message : String(error),
      total: 0,
      offset: page.offset,
      changes: [],
    }
  }
  return { ...report, canApply: !collisions.length, ...diff(current.scene, candidate, page) }
}
