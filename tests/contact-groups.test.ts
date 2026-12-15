import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { sphere } from '../verification/central.js'
import { constraint } from '../src/physics/impulse.js'
import { contactGroups, jointContacts } from '../src/physics/contact-groups.js'
import { variableBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

// Scan every row for neighbors. Independent of the Rust adjacency representation.
function reference(input: number[][]) {
  const remaining = new Set(input.keys())
  const order: number[] = [],
    groups: number[] = []
  for (const start of remaining) {
    const queue = [start]
    remaining.delete(start)
    for (const i of queue) {
      for (const id of input[i].slice(0, 2)) {
        if (!id) continue
        for (const j of remaining) {
          if (input[j][0] === id || input[j][1] === id) {
            queue.push(j)
            remaining.delete(j)
          }
        }
      }
    }
    const flags = queue.map((i) => input[i][2])
    const linked = flags.some((f) => f & 1)
    const eligible =
      linked && queue.length > 1 && flags.some((f) => f & 2) && flags.every((f) => !(f & 4))
    order.push(...queue)
    groups.push(queue.length, eligible ? 2 : linked ? 1 : 0)
  }
  return { count: groups.length / 2, data: [...order, ...groups] }
}
test('native and WASM preserve stable endpoint and breadth-first traversal across changing islands', () => {
  const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
  const batches = [variableBatch('islands_v1'), variableBatch('islands_v1', wasm)]
  let seed = 81
  const random = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  for (let trial = 0; trial < 400; trial++) {
    const n = random(80) + 1
    const ids = 1 + random(2 * n)
    const rows = Array.from({ length: n }, () => [random(ids), random(ids), random(8)])
    const expected = reference(rows)
    for (const batch of batches) {
      batch.resize(3 * n).set(rows.flat())
      assert.equal(batch.run(), expected.count)
      assert.deepEqual([...batch.packet.subarray(0, expected.data.length)], expected.data)
    }
  }
})
test('shared fixed supports, transient contacts and independent groups preserve refinement offsets', () => {
  const [a, b, c, d, e, f, g, h] = Array.from({ length: 8 }, () => sphere(1, 0))
  const floor = sphere(Infinity, 0)
  function row(x: typeof a, y: typeof b, steady = true) {
    const contact = constraint(x, y, new Vector3(), new Vector3(1, 0, 0), 0, 0, 0)
    contact.sustained = steady
    return contact
  }
  const rows = [
    row(a, b),
    row(c, floor),
    row(d, e),
    row(f, g),
    row(b, floor, false),
    row(g, h),
    row(e, floor),
  ]
  const driven = new Set<object>([a, e, h])
  const result = jointContacts(rows, (x) => driven.has(x), driven)
  assert.deepEqual(result.independent, [rows[1]])
  assert.deepEqual(
    result.contacts.map((c) => rows.indexOf(c)),
    [0, 4, 2, 6, 3, 5],
  )
  assert.deepEqual(result.refinements, [2, 2, 4, 2])
})
test('duplicate rows keep identity and nested grouping cannot overwrite outer storage', () => {
  const a = ['x'],
    b = ['x', 'y'],
    c = ['z']
  const groups = contactGroups([a, c, b, a], (row) => {
    assert.deepEqual(
      contactGroups([1, 2, 3], (i) => [i % 2]),
      [[1, 3], [2]],
    )
    return row
  })
  assert.deepEqual(groups, [[a, b], [c]])
  assert.throws(() => contactGroups([a, b], () => [1, 2, 3]), /two endpoints/)
})
