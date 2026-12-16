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

for (const module of [undefined, wasm]) {
  test(
    (module ? 'WASM' : 'native') +
      ' schedules only connected out-of-limit drive components without applying predicted stops',
    () => {
      // Each observation-only joint connects to fixed body 1. The two moving
      // pairs are interleaved. Body 4 violates a limit but has no partner.
      const endpoints = [2, 3, 4, 3, 2]
      const offset = 9 + 37 * endpoints.length
      const plan = offset + 6 * 4 + 11 * endpoints.length + 2
      const batch = variableBatch('joint_v3', module)
      const p = batch.resize(plan + 1 + endpoints.length)
      p.fill(0)
      p.set([0, 4, endpoints.length, 1, 0, 16, 0, offset, 0])
      for (const [i, b] of endpoints.entries()) {
        const start = 9 + 37 * i
        p.set([1, b, 0, 1, 0, 3, -1, 1], start)
        p[start + 15] = p[start + 15 + 18] = 1
      }
      p[offset + 6] = 2
      p[offset + 12] = -3
      p[offset + 18] = 4
      assert.equal(batch.run(), 0)
      assert.deepEqual([...batch.packet.slice(plan, plan + 5)], [4, -1, 5, -2, 4])
      assert.equal(batch.packet[offset + 6], 2)
      batch.packet[offset + 6] = 1
      batch.packet[offset + 12] = -1
      assert.equal(batch.run(), 0)
      assert.equal(batch.packet[plan], 0)
      batch.packet[5] = 128
      batch.packet[offset + 6] = 2
      assert.equal(batch.run(), 0)
      assert.equal(batch.packet[plan], 0)
      const short = batch.packet.slice(0, -1)
      batch.resize(short.length).set(short)
      assert.equal(batch.run(), -1)
    },
  )
}

test('a contact reopened by a lock schedules the mixed pair and excludes a separate support', () => {
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('joint_v3', module)
    const joint = 9 + 2 * 66
    const offset = joint + 15 + 22
    const plan = offset + 2 * 4 + 3 * 6 + 11 + 2
    const p = batch.resize(plan + 4)
    p.fill(0)
    p.set([2, 3, 1, 1, 0, 16, 0, offset, 0])
    // A unit target fights the x lock every pass. The first contact shares
    // only the fixed support, and must not enter the correction.
    for (const [i, body] of [3, 2].entries()) {
      const at = 9 + 66 * i
      p.set([body, 1, 1, 0, 1], at)
      p[at + 19] = p[at + 21] = 1
    }
    p.set([1, 2, 0, 1, 1, 0, -1, 1], joint)
    p[joint + 15] = p[joint + 15 + 9] = p[joint + 15 + 18] = 1
    assert.equal(batch.run(), 0)
    assert.deepEqual([...batch.packet.slice(plan, plan + 3)], [2, -1, 3])
    assert.equal(batch.packet[offset + 4], 16)
    assert.equal(batch.packet[offset + 8 + 6], 0)
  }
})

test('v4 resolves oblique locks and publishes the balancing reactions without host intervention', () => {
  const offset = 9 + 2 * 37
  const state = offset + 12
  const caps = state + 22 + 2
  const input = new Float64Array(caps + 2 + 52 + 5)
  input.set([0, 2, 2, 1, 0, 16, 0, offset, 0])
  // A moving unit mass starts at (0,1). The two nonorthogonal locks need
  // impulses (4/3,0) and (-4/3,-1) to bring it to rest simultaneously.
  for (const [i, axis] of [
    [1, 0, 0],
    [0.8, 0.6, 0],
  ].entries()) {
    const at = 9 + i * 37
    input.set([1, 2, 0, 1, 1, 0, -1, 1], at)
    input.set(axis, at + 15)
    input.set(axis, at + 15 + 9)
    input[at + 15 + 18] = 1
  }
  input[offset + 7] = 1
  input[caps + 2 + 25] = input[caps + 2 + 51] = 1
  const results = []
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('joint_v4', module)
    batch.resize(input.length).set(input)
    assert.equal(batch.run(), 0)
    const p = batch.packet
    assert.ok(Math.hypot(...p.slice(offset + 6, offset + 9)) < 1e-12)
    assert.ok(Math.abs(p[state + 3] - 4 / 3) < 1e-12)
    assert.ok(Math.abs(p[state + 14] + 4 / 3) < 1e-12)
    assert.ok(Math.abs(p[state + 15] + 1) < 1e-12)
    results.push(p.slice())
    for (const [i, value] of [
      [4, 1],
      [5, 128],
      [9 + 14, 1],
      [caps, -1],
      [caps + 2, NaN],
    ]) {
      const packet = batch.resize(input.length)
      packet.set(input)
      packet[i] = value
      assert.equal(batch.run(), -1)
    }
    batch.resize(input.length - 1).set(input.slice(0, -1))
    assert.equal(batch.run(), -1)
  }
  assert.deepEqual(results[0], results[1])
})
