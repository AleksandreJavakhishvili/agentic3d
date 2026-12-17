import { child, pointerParts, readPath, scenePointer } from './scene-pointer.js'
import { samples } from './heightfield.js'
import { isDeepStrictEqual as equal } from 'node:util'
import { z } from 'zod'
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
function hasEntry(value: unknown, name: string): value is Record<string, unknown> {
  return object(value) && Object.hasOwn(value, name)
}
export const restorePaths = z
  .array(
    scenePointer.refine((path) => !/^\/(version|generator)(\/|$)/.test(path), 'Read-only scene root'),
  )
  .min(1)
  .max(32)
  .refine(
    (paths) =>
      paths.length <= 32 &&
      paths.every((path, i) =>
        paths.every((other, j) => i === j || (path !== other && !path.startsWith(other + '/'))),
      ),
    'Restore paths must be unique and cannot overlap',
  )
  .optional()

// Store.get returns fresh snapshots, so writes stay local until the combined scene validates.
export function copyRestorePaths(source: Scene, destination: Scene, paths: string[]) {
  for (const path of paths) {
    const parts = pointerParts(path)
    const value = readPath(source, parts)
    if (value === undefined) throw Error('Missing restore source at ' + path)
    const key = parts.pop()!
    const parent = readPath(destination, parts)
    if (Array.isArray(parent)) {
      if (child(parent, key) === undefined) throw Error('Missing restore array index at ' + path)
      parent[Number(key)] = value
    } else if (object(parent)) {
      parent[key] = value
    } else {
      throw Error('Missing restore destination parent at ' + path)
    }
  }
  return destination
}

export const selectFields = z
  .array(scenePointer)
  .max(32)
  .optional()
  .describe(
    'Return selected scene fields instead of the full scene. Use JSON Pointers or [] for metadata only. Values over 512 bytes return a digest.',
  )

type Field = { value: unknown } | { missing: true } | { bytes: number; sha256: string }
function summarize(value: unknown): Field {
  if (value === undefined) return { missing: true }
  const json = JSON.stringify(value)
  const bytes = Buffer.byteLength(json)
  return bytes <= 512 ? { value } : { bytes, sha256: sha256(json) }
}

function compact(value: unknown) {
  const field = summarize(value)
  return 'value' in field ? field.value : field
}

// A missing field is data, not a failed write. Validate pointer syntax before
// committing and only read from the exact scene the store returned.
export function revisionResponse(record: { revision: number; scene: Scene }, select?: string[]) {
  if (!select) return record
  const fields: Record<string, Field> = {}
  for (const path of new Set(select)) {
    fields[path] = summarize(readPath(record.scene, pointerParts(path)))
  }
  return { revision: record.revision, fields }
}

function sameGrid(a: number[][], b: number[][]) {
  return a.length === b.length && a[0].length === b[0].length
}

// Keep vectors, tracks and buffers atomic. Do not hash values outside this page.
function diff(before: Scene, after: Scene, { offset, limit }: Page) {
  const changes: Change[] = []
  let total = 0
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b) return
    if (object(a) && object(b)) {
      for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
        if (key === 'heights' && a.kind === 'heightfield' && b.kind === 'heightfield') {
          const from = a.heights as number[][],
            to = b.heights as number[][]
          if (sameGrid(from, to)) {
            for (const [y, row] of from.entries())
              for (const [x, value] of row.entries())
                if (value !== to[y][x]) visit(value, to[y][x], path + '/heights/' + y + '/' + x)
            continue
          }
        }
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
  function check(parts: string[], dependency = false) {
    const read = (scene: Scene) => readPath(scene, parts)
    const latest = read(current)
    if (!equal(latest, read(original)) && (dependency || !equal(latest, read(desired))))
      paths.add('/' + parts.map(pointer).join('/'))
  }
  if (original.generator !== current.generator) paths.add('/generator')
  // Copying depends on the original link, the whole source and an unused destination,
  // even when a concurrent write happens to match the requested result.
  for (const [name, edit] of Object.entries(changes.parts ?? {})) {
    if (!edit?.asset || typeof edit.asset === 'string') continue
    check(['shapes', original.parts![name].asset!], true)
    check(['shapes', edit.asset.copyAs], true)
    if (current.parts?.[name]) {
      check(['parts', name, 'shape'], true)
      check(['parts', name, 'asset'], true)
    }
  }
  for (const [group, value] of Object.entries(changes)) {
    if (group === 'set') {
      for (const path of Object.keys(value ?? {})) {
        // A concurrent insertion or reorder can change what an index refers to.
        const parts: string[] = []
        let target: unknown = desired
        for (const key of pointerParts(path)) {
          if (Array.isArray(target)) break
          parts.push(key)
          target = child(target, key)
        }
        check(parts)
      }
    } else if (group === 'groomEdits') {
      for (const [name, edits] of Object.entries(changes.groomEdits ?? {})) {
        if (current.shapes?.[name]?.kind !== 'groom') check(['shapes', name])
        else for (const key of Object.keys(edits)) check(['shapes', name, key])
      }
    } else if (group === 'heightEdits') {
      for (const [name, blocks] of Object.entries(changes.heightEdits ?? {})) {
        const a = original.shapes?.[name],
          b = current.shapes?.[name]
        if (a?.kind !== 'heightfield' || b?.kind !== 'heightfield' || !sameGrid(a.heights, b.heights)) {
          check(['shapes', name])
          continue
        }
        for (const { x, y } of samples(blocks)) check(['shapes', name, 'heights', String(y), String(x)])
      }
    } else if (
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
    } else check([group === 'solver' || group === 'massesKg' ? 'physics' : group])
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
