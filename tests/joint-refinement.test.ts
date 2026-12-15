import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { sphere } from '../verification/central.js'
import { constraint } from '../src/physics/impulse.js'
import { prepareNormalRefinement } from '../src/physics/normal-block.js'
import {
  indexContacts,
  packContactAxes,
  packContactState,
  readContacts,
  type BodyIds,
} from '../src/physics/relax.js'
import { variableBatch } from '../src/physics/rigid-runtime.js'
import { rigidWasmFile } from '../src/portable/files.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))

// Exercise the prior interrupted solver as an independent host reference.
// The second group uses global endpoint IDs larger than its local factor size.
function trial(
  internal: boolean,
  module: WebAssembly.Module | undefined,
  friction: number,
  reverse: boolean,
  coupled = false,
) {
  const groups = [9, 3].map((n, g) => {
    const bodies = Array.from({ length: n + 1 }, (_, i) => {
      const body = sphere(1 + (i % 3), i)
      body.velocity.y = Math.sin(i)
      if (g && i === n) {
        body.invMass = 0
        body.invInertia.setScalar(0)
      }
      return body
    })
    const rows = bodies
      .slice(0, -1)
      .map((a, i) =>
        constraint(
          a,
          bodies[i + 1],
          new Vector3(),
          new Vector3(1, coupled && g && i === 1 ? 0.25 : 0, 0).normalize(),
          friction,
          0,
          0,
        ),
      )
    return reverse ? rows.reverse() : rows
  })
  const contacts = groups.flat()
  const ids: BodyIds = new Map()
  indexContacts(contacts, ids)
  const loads = 9 + 66 * contacts.length
  const size = loads + 4 * contacts.length + 6 * ids.size
  const batch = variableBatch(internal ? 'joint_v2' : 'joint_v1', module)
  let packet = batch.resize(size + (internal ? 6 : 0))
  packet.set([contacts.length, ids.size, 0, 0.01, 0, 16, internal ? 2 : 1, loads, 0])
  if (internal) packet.set([0, 0, 0, 9, 9, 3], size)
  packContactAxes(contacts, ids, packet, 9)
  const stats = { normalBlocks: 0, peakFactorEntries: 0 }
  const refinements = internal
    ? []
    : groups.flatMap((group) => prepareNormalRefinement(group, stats) ?? [])
  if (!internal) assert.equal(refinements.length, coupled ? 1 : 2)
  let passes = 0,
    calls = 0
  for (;;) {
    packContactState(contacts, ids, packet, loads)
    passes = batch.run()
    packet = batch.packet
    calls++
    assert.ok(passes >= 0 && calls <= 16)
    readContacts(contacts, ids, packet, loads)
    if (passes < 256) break
    assert.equal(internal, false)
    for (const refine of refinements) if (refine()) stats.normalBlocks++
    packet[4] = passes - 256
    packet[8] = 1
  }
  if (internal) {
    stats.normalBlocks = packet[size]
    stats.peakFactorEntries = packet[size + 1]
    assert.equal(calls, 1)
  } else assert.ok(calls > 1)
  assert.ok(stats.normalBlocks > 0)
  return { passes, stats, state: packet.slice(loads, size) }
}

for (const mu of [0, 0.4])
  for (const reverse of [false, true]) {
    test(
      'Rust joint refinement matches interrupted passes with friction ' + mu + ' and reverse ' + reverse,
      () => {
        const expected = trial(false, undefined, mu, reverse)
        for (const module of [undefined, wasm])
          assert.deepEqual(trial(true, module, mu, reverse), expected)
      },
    )
  }

test('a friction-coupled group falls back without dropping the eligible group', () => {
  const expected = trial(false, undefined, 0.4, false, true)
  for (const module of [undefined, wasm])
    assert.deepEqual(trial(true, module, 0.4, false, true), expected)
})
