import { home } from './isolated.js'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync, readFileSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import { prepareNormalRefinement, refineNormals } from '../src/physics/normal-block.js'
import { sphere } from '../verification/central.js'
import { layout } from '../src/physics/strand-contact.js'
import { minimumRise } from '../src/physics/strand-solid.js'
import { contactRelaxation, independentContacts } from '../src/physics/relax.js'
import { constraint, impulseRow, contactRows, contactStorage } from '../src/physics/impulse.js'
import {
  variableBatch,
  driveKernel,
  fixedBatch,
  motionLayout,
  jointKernel,
  motionKernel,
  solveNormal,
  wasmNormal,
  solveFriction,
  wasmFriction,
} from '../src/physics/rigid-runtime.js'
import type { Body } from '../src/physics/native.js'
import { rigidCrossings } from '../src/physics/rigid-crossing.js'
import { makeSweep } from '../src/physics/broadphase.js'
import { makeSweep as reference } from './reference-sweep.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { verifyOfflineWin } from './offline-win.js'
import { evaluate, openPhysics } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import cargo from '../examples/cargo-push.json' with { type: 'json' }
import route from '../examples/replays/cargo-push.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
test('point response and friction match across native and browser kernels', () => {
  const stride = 6 + motionLayout.properties + 13,
    output = 13 + 2 * stride
  function pair(name: 'point_response_v1' | 'point_friction_v1', size: number) {
    const native = fixedBatch(name, size)
    const browser = fixedBatch(name, size, wasm)
    const p = native.packet
    return {
      p,
      check(expected: number) {
        browser.packet.set(p)
        assert.equal(native.run(), expected)
        assert.equal(browser.run(), expected)
        assert.deepEqual(browser.packet, p)
      },
    }
  }
  const { p, check } = pair('point_response_v1', output + 9)
  p.set([0.25, 1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1])
  // Opposite pins on a spinning sphere. As a couple they cause
  // rotation without translation. A second body changes both terms.
  for (const [offset, sign] of [
    [13, 1],
    [13 + stride, -1],
  ]) {
    p.set([0, 0.5 * sign, 0, 2 * sign, 0, 0.2, 1, 0, 0, 0, 0.125, 0.125, 0.125], offset)
    p[offset + stride - 5] = 3
    p[offset + stride - 1] = 1
  }
  check(0)
  assert.equal(p[output], -1.5)
  assert.equal(p[output + 3], 0.5)
  assert.equal(p[output + 4], 0)
  p[13 + stride] = 1
  check(0)
  assert.equal(p[output + 3], 0.35)
  assert.equal(p[output + 4], 0.1)
  p[13 + 2] = 1
  check(0)
  assert.equal(p[output + 6], -0.0625)
  p[2] = 3
  check(-1)
  const friction = pair('point_friction_v1', 13)
  for (const [mu, status] of [
    [0.1, 1],
    [10, 0],
  ]) {
    friction.p.set([-2, 1, 0.5, mu, 3, 0.5, -0.3, 2, 0.2, 1])
    friction.check(status)
    const [n, j, k] = friction.p.slice(10)
    assert.ok(Math.abs(3 * n + 0.5 * j - 0.3 * k - 2) < 1e-12)
    assert.ok(Math.hypot(j, k) <= mu * n + 1e-12)
  }
  friction.p[7] = 0
  friction.check(2)
  assert.deepEqual([...friction.p.slice(10)], [2 / 3, 0, 0])
})

test('two layers share carrier recoil and preserve the same history in Rust and WASM', () => {
  const row = 52,
    vel = row + layout.stride,
    tail = vel + 6 + 21
  const layers = [1, 2].map((flag) => {
    const native = fixedBatch('fibers_v1', tail + 45)
    const browser = fixedBatch('fibers_v1', native.packet.length, wasm)
    const p = native.packet
    p.set([0, 1, minimumRise, 0.25])
    p[36] = 1
    p.set([1, 4, -1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, flag], tail)
    function run(mode: number, expected = 0) {
      p[0] = mode
      browser.packet.set(p)
      assert.equal(native.run(), expected)
      assert.equal(browser.run(), expected)
      assert.deepEqual(browser.packet, p)
    }
    run(7)
    return { run, p, balance: p.subarray(tail + 20, tail + 39) }
  })
  // Four 1 kg nodes would each move -1 mm freely. Sharing the
  // correction with a 4 kg body moves every history by half a mm.
  const [first, last] = layers
  first.run(8)
  last.balance.set(first.balance)
  last.run(8)
  assert.equal(last.balance[0], 8)
  assert.equal(last.balance[6], -0.5)
  first.balance.set(last.balance)
  for (const { run, p } of layers) {
    run(9)
    assert.equal(p[tail + 41], -4)
    for (const k of [layout.joint, layout.tip]) assert.equal(p[row + k + 5], 0.5)
    assert.equal(p[vel + 2], -0.5)
    assert.equal(p[vel + 5], -0.5)
    p[tail + 2] = 4
    run(8, -1)
  }
})

test('resident two-link state stays identical through native and WebAssembly integration', () => {
  const nodes = 52,
    mesh = nodes + layout.stride + 6
  const native = fixedBatch('fibers_v1', mesh + 21)
  const browser = fixedBatch('fibers_v1', native.packet.length, wasm)
  const p = native.packet
  const geometry = [1, 0, 0, 0, 1, 0, -1, -1, 0, 1, 0, 1, 0, 1, 1, -1, -1, 1, 0, 0, 2]
  p.set([0, 1, minimumRise, 1 / 120, 0.92, 0.15, 0.35])
  p[36] = 1
  for (const i of [8, 13, 18, 23]) p[i] = 1
  p.set(geometry, mesh)
  function compare(mode: number) {
    p[0] = mode
    browser.packet.set(p)
    const result = native.run()
    assert.equal(browser.run(), result)
    assert.deepEqual(browser.packet, p)
    return result
  }
  assert.equal(compare(5), 0)
  assert.deepEqual([...p.slice(nodes, nodes + 2)], [1, 1])
  assert.equal(compare(0), 0)
  const resident = browser.packet
  for (let i = 0; i < 32; i++) {
    p[7] = 1
    p[20] = i * 0.05
    p[26] = -0.02
    if (i === 16) p[6] = 0
    assert.equal(compare(1), 0)
    p[nodes + layout.tip + 1] += 0.01
    assert.equal(compare(2), 0)
    assert.equal(compare(3), 0)
  }
  assert.equal(browser.packet, resident)
  p.set([0, 0, -10, 0.1, 1, 0], 24)
  p.fill(0, 37, 40)
  assert.equal(compare(4), 0)
  assert.ok(p[37] > 0 && p[38] > 0)
  p[20] *= -1
  assert.equal(compare(6), 0)
  assert.deepEqual([...p.slice(mesh, mesh + 9)], geometry.slice(0, 9))
  assert.notEqual(p[mesh + 19], 0)
  p[1]++
  assert.equal(compare(0), -1)
})

test('grouped fiber passes match in native and WASM across memory growth and masked blocks', () => {
  const count = 1026,
    nodes = 45,
    old = nodes + count * layout.stride,
    flags = old + count * layout.stride,
    events = flags + count
  const native = fixedBatch('pairs_v1', events + count * 6)
  const web = fixedBatch('pairs_v1', native.packet.length, wasm)
  const p = native.packet
  p.set([2, count, 0, 1, 0])
  for (let layer = 0; layer < 2; layer++) {
    p.set([count / 2, 0.25, 1 + layer, 0, 1, 1, 1], 5 + layer * 20)
    for (let j = 0; j < count / 2; j++) {
      const i = j + (layer * count) / 2
      for (const [base, z] of [
        [nodes, 1],
        [old, -1],
      ]) {
        const start = base + i * layout.stride
        for (const [k, x] of [
          [layout.baseIndex, -1],
          [layout.joint, 0],
          [layout.tip, 1],
        ]) {
          p.set(layer ? [4 * j, x, 0] : [4 * j + x, 0, z], start + k)
        }
      }
      if (!layer) p[events + i * 6 + 2] = p[events + i * 6 + 5] = 2
    }
  }
  function compare() {
    web.packet.set(p)
    const result = native.run()
    assert.equal(web.run(), result)
    assert.deepEqual(web.packet, p)
    return result
  }
  const original = p.slice()
  assert.equal(compare(), 0)
  assert.ok(p[13] >= count / 2)
  assert.equal(p[13], p[33])
  assert.ok(p.subarray(flags, events).every((x) => x === 1))
  assert.ok(p[events + 2] < 2)
  p.set(original)
  p[2] = -1
  p[nodes + layout.joint + 2] = 0
  const before = p.slice(nodes)
  assert.equal(compare(), 0)
  assert.ok(p[16] > 0)
  assert.equal(p[16], p[17])
  assert.deepEqual(p.subarray(nodes), before)
  p[5] = count + 1
  assert.equal(compare(), -1)
})

test('strand batches preserve inspection, projection and inactive rows on both targets', () => {
  const { stride, baseIndex, normalIndex, joint, tip } = layout
  const count = 256,
    output = 27 + stride * count
  const native = fixedBatch('strand_v1', output + 16 * count)
  const browser = fixedBatch('strand_v1', native.packet.length, wasm)
  const p = native.packet
  // Only the last strand touches a horizontal box at z = 9.
  p.set([
    0,
    0,
    0,
    10,
    0,
    0,
    0,
    1,
    1,
    1,
    1,
    count,
    0.25,
    0.125,
    minimumRise,
    1e-8,
    -1,
    Math.sqrt(3),
    stride,
    baseIndex,
    normalIndex,
    joint,
    tip,
  ])
  for (let i = 0; i < count; i++) {
    const at = 27 + i * stride,
      x = i === count - 1 ? 0 : 20
    p.set([5, 5], at)
    p.set([x, 0, 0], at + baseIndex)
    p.set([0, 0, 1], at + normalIndex)
    p.set([x, 0, 5], at + joint)
    p.set([x, 0, 10], at + tip)
  }
  function compare() {
    browser.packet.set(p)
    const hits = native.run()
    assert.equal(browser.run(), hits)
    assert.deepEqual(browser.packet, p)
    return hits
  }
  const before = p.slice(27, output)
  assert.equal(compare(), 1)
  assert.deepEqual(p.slice(27, output), before)
  p[16] = 0
  p[11]--
  assert.equal(compare(), 0)
  assert.deepEqual(p.slice(27, output), before)
  p[11]++
  assert.equal(compare(), 1)
  assert.deepEqual(p.slice(27, output - stride), before.slice(0, -stride))
  const mid = new Vector3().fromArray(p, output - stride + joint)
  const end = new Vector3().fromArray(p, output - stride + tip)
  assert.ok(Math.abs(end.distanceTo(mid) - 5) < 1e-12)
  assert.ok(end.z <= 9 + 1e-8)
  p[11]++
  assert.equal(compare(), -1)
})

test('moving link entry brackets and contact witnesses agree in Rust and WASM', () => {
  const native = fixedBatch('link_sweep_v1', 46)
  const web = fixedBatch('link_sweep_v1', 46, wasm)
  const p = native.packet
  function compare() {
    web.packet.set(p)
    const flags = native.run()
    assert.equal(web.run(), flags)
    assert.deepEqual(web.packet, p)
    return flags
  }
  // The link moves from x=-4 to 4, crossing a unit sphere at t=3/8.
  p.set([
    1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, -4, -2, 0, -4, 2, 0, 4, -2, 0, 4, 2, 0, 0, 0,
    0, 0,
  ])
  assert.equal(compare(), 1)
  assert.equal(p[34], 3 / 8)
  assert.ok(p[35] > 3 / 8 && p[35] - p[34] <= 2 ** -24)
  assert.equal(p[36], 0.5)
  p[20] = p[23] = p[26] = p[29] = 2
  assert.equal(compare(), 0)
  p[20] = p[23] = p[26] = p[29] = 0
  p[18] = p[21] = 0
  assert.equal(compare(), 4)
  p[18] = p[21] = -4
  p[0] = 0
  p[6] = Math.sin(0.4)
  p[7] = Math.cos(0.4)
  p[33] = 1.5
  assert.equal(compare(), 1)
  p[30] = -1
  assert.equal(compare(), -1)
})

test('native and WASM agree for rotated solids and interior tapered contacts', () => {
  const native = fixedBatch('sphere_v1', 27)
  const web = fixedBatch('sphere_v1', 27, wasm)
  const p = native.packet
  function compare() {
    web.packet.set(p)
    const result = native.run()
    assert.equal(web.run(), result)
    assert.deepEqual(web.packet, p)
    return result
  }
  p.set([1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 52, Infinity, -2, 1, 0, 0.25, 2, 1, 0, 0.25])
  assert.equal(compare(), 1)
  assert.deepEqual([...p.slice(21)], [0, 1, 0, 0.25, 0.5, 0])
  // The constant-radius sphere case is exact even without bisection.
  p[11] = 0
  for (const [start, end, expected] of [
    [-1, 3, 0.25],
    [1, 3, 0],
    [-3, -1, 1],
    [1, 1, 0],
  ]) {
    p[13] = start
    p[17] = end
    assert.equal(compare(), 1)
    assert.equal(p[25], expected)
    assert.equal(p[24], 1.25 - Math.hypot(start + (end - start) * expected, 1))
  }
  p[13] = -2
  p[17] = 2
  p[11] = -1
  p[12] = 0
  assert.equal(compare(), 0)
  const axis = new Vector3(2, 1, -3).normalize()
  for (let i = 0; i < 192; i++) {
    p[0] = i % 3
    new Quaternion().setFromAxisAngle(axis, i / 23).toArray(p, 4)
    p[14] = (i - 96) / 39
    p[20] = 0
    p[11] = 48
    assert.equal(compare(), 1)
    assert.ok(p[25] >= 0 && p[25] <= 1)
    assert.ok(Math.abs(Math.hypot(p[21], p[22], p[23]) - 1) < 1e-12)
    const deepest = p[24]
    p[11] = -1
    p[12] = Infinity
    assert.equal(compare(), 1)
    assert.ok(deepest >= p[24] - 1e-10)
  }
  p[11] = 48.5
  assert.equal(compare(), -1)
})

test('box contacts, clearance and sweep projections agree across Rust bindings', () => {
  const native = fixedBatch('boxes_v1', 82)
  const browser = fixedBatch('boxes_v1', 82, wasm)
  const p = native.packet
  function compare(mode: number) {
    p[0] = mode
    browser.packet.set(p.subarray(0, mode === 4 ? 28 : 22))
    const code = native.run()
    assert.equal(browser.run(), code)
    assert.deepEqual(browser.packet, p)
    return code
  }
  // Clipping two unit squares with a 45 degree relative twist yields an octagon.
  p.set([0, 0, 1.75, 0, 0, 0, 1, 1, 1, 1], 2)
  p.set([0, 0, 0, 0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8), 1, 1, 1], 12)
  assert.equal(compare(1), 9)
  assert.equal(p[25], 0.25)
  for (let i = 0; i < 8; i++) {
    const [x, y, z] = p.subarray(26 + 3 * i, 29 + 3 * i)
    assert.equal(z, 0.875)
    assert.ok(Math.abs(Math.abs(x) + Math.abs(y) - Math.SQRT2) < 1e-14)
  }
  const axis = new Vector3(1, 2, 3).normalize()
  for (let i = 0; i < 256; i++) {
    new Quaternion().setFromAxisAngle(axis, i / 31).toArray(p, 5)
    p[2] = i % 4
    p[4] = 0.2
    const hit = compare(1)
    assert.ok(hit === 0 || hit >= 2)
    assert.equal(compare(0), Number(hit > 0))
    assert.equal(compare(2), 1)
    assert.equal(p[25] <= 2e-8, hit > 0)
    assert.ok(compare(3) >= 6)
    p.set([-5, 0, 0, i % 2 === 0 ? 0 : 2, 0, 0], 22)
    p[1] = i % 2
    assert.ok([0, 1].includes(compare(4)))
  }
})

test('kinematic path buffers isolate interleaved worlds and preserve shortest-arc probes', () => {
  const size = 3 + 38 * 2
  const batches = [fixedBatch('path_v1', size), fixedBatch('path_v1', size, wasm)]
  const independent = fixedBatch('path_v1', size, wasm)
  assert.notEqual(independent.packet.buffer, batches[1].packet.buffer)
  const angle = 0.71
  const target = [0, 0, -Math.sin(angle / 2), -Math.cos(angle / 2)]
  for (const { packet: p } of batches) {
    p.set([0.5, -1, -1])
    for (const at of [3, 41]) {
      p.set([2, 0, 0, 4, 2, 0, 0, 0, 0, 0, 1, 3, 1, 0, ...target], at)
    }
  }
  function step(u: number, index = -1) {
    for (const { packet, run } of batches) {
      packet[1] = u
      packet[2] = index
      assert.equal(run(), 0)
    }
    assert.deepEqual(batches[0].packet, batches[1].packet)
    return batches[0].packet
  }
  const p = step(-1)
  const untouched = p.slice(41)
  for (let i = 0; i < 128; i++) {
    const u = i / 128
    step(u, 0)
    assert.ok(Math.abs(p[3 + 25] - (3 * u + 2 * Math.cos(angle * u))) < 1e-14)
    assert.ok(Math.abs(p[3 + 33] - (2 + 4 * angle * Math.cos(angle * u))) < 1e-14)
  }
  assert.deepEqual(p.slice(41), untouched)
  assert.deepEqual(independent.packet, new Float64Array(size))
  step(0.25)
  const y = p[3 + 26]
  step(0.95, 0)
  step(1)
  assert.deepEqual([...p.slice(3 + 28, 3 + 32)], target)
  assert.equal(p[3 + 36], p[3 + 26] - y)
  assert.deepEqual(p.slice(3, 41), p.slice(41))
})

test('Rust motion preserves free angular momentum and matches WASM over repeated steps', () => {
  // A compound body with a non-diagonal inertia, a locked sphere and a disabled body.
  const start = 1 + 3 * 22
  const p = new Float64Array(start + 3 * 26)
  p[0] = 1 / 120
  p[1] = 2
  p.set([2, 1, 0, 1, 2, 0, 0, 0, 3], 5)
  p.set([2 / 3, -1 / 3, 0, -1 / 3, 2 / 3, 0, 0, 0, 1 / 3], 14)
  for (const i of [1, 2]) {
    p[1 + i * 22] = i === 1 ? 3 : 1
    p.set([1, 1, 1], 5 + i * 22)
  }
  p[start] = p[start + 26] = 1
  p.set([3, 2, 1], start + 7)
  p[start + 13] = p[start + 26 + 13] = 1
  p[start + 26 + 14] = 6
  p[start + 26 + 17] = 20
  p[start + 52 + 4] = 10
  const resident = fixedBatch('motion_v1', p.length, wasm)
  resident.packet.set(p)
  const browser = p.slice()
  const nativeStep = motionKernel(),
    webStep = motionKernel(wasm)
  for (let i = 0; i < 120; i++) {
    assert.equal(nativeStep(p), 0)
    assert.equal(webStep(browser), 0)
    assert.equal(resident.run(), 0)
  }
  assert.deepEqual(p, browser)
  assert.deepEqual(p, resident.packet)
  assert.equal(p[start + 52 + 1], 0)
  assert.equal(p[start + 26 + 7], 0)
  assert.ok(Math.abs(p[start + 26 + 1] - 3) < 1e-12)
  const q = new Quaternion().fromArray(p, start + 10)
  const local = new Vector3().fromArray(p, start + 7).applyQuaternion(q.clone().invert())
  const L = new Vector3(2 * local.x + local.y, local.x + 2 * local.y, 3 * local.z).applyQuaternion(q)
  assert.ok(L.distanceTo(new Vector3(8, 7, 3)) < 1e-11)
  for (const step of [nativeStep, webStep]) assert.equal(step(p.subarray(0, p.length - 1)), -1)
})

test('native and WASM motor integration match a unit-mass driven joint', () => {
  const bindings = [undefined, wasm].map((module) => ({
    drive: driveKernel(module),
    joint: jointKernel(module),
    resident: variableBatch('joint_v1', module),
  }))
  for (const [h, target, damping, external, cap] of [
    [1e-10, 2, 0.001, 0, 10],
    [0.25, 1, 4, 0, 10],
    [0.5, -3, 5, 2, 1],
    [0.75, 0.1, 12, 5, 2],
  ]) {
    const [native, browser] = bindings.map(({ drive, joint, resident }) => {
      const motor = new Float64Array(9)
      motor.set([h, target, damping, external, cap])
      assert.equal(drive(motor), 0)
      // Fixed A and unit mass B. One unlocked x axis, no contacts.
      const packet = new Float64Array(69)
      packet.set([
        0,
        2,
        1,
        h,
        0,
        1,
        0,
        46,
        0,
        1,
        2,
        0,
        1,
        0,
        2,
        -100,
        100,
        damping,
        damping * target,
        cap * h,
        target,
        external,
        cap,
        0,
      ])
      packet[24] = packet[33] = packet[42] = 1
      packet[52] = external * h
      resident.resize(packet.length).set(packet)
      assert.equal(joint(packet), 0)
      assert.equal(resident.run(), 0)
      assert.deepEqual(resident.packet, packet)
      assert.equal(packet[58], motor[7])
      assert.equal(packet[52], external * h + motor[7])
      assert.ok(Math.abs(motor[7]) <= cap * h)
      if (!external) assert.ok(Math.abs(motor[7] + target * Math.expm1(-damping * h)) < 1e-15)
      return { motor, packet }
    })
    assert.deepEqual(browser, native)
  }
})

test('native Rust and WASM match independent pair enumeration and the legacy sweep', () => {
  let seed = 42
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  for (const offset of [0, 16, 77]) {
    const bodies = Array.from({ length: 128 }, () => ({
      enabled: true,
      bound: 1,
      position: new Vector3(),
    }))
    const fixed = bodies.slice(0, offset),
      moving = bodies.slice(offset)
    const old = reference(fixed, moving)!
    const sweeps = [makeSweep(fixed, moving)!, makeSweep(fixed, moving, wasm)!]
    assert.deepEqual(
      sweeps.map((s) => s.execution),
      ['rust-node', 'rust-wasm'],
    )
    for (let frame = 0; frame < 32; frame++) {
      for (const b of bodies) {
        b.enabled = frame === 0 || random() > 0.1
        b.bound = 1 + random() * 3
        const scale = frame % 7 === 0 ? 0 : 25
        b.position.set(random() * scale, random() * scale, random() * scale)
        b.position.setComponent(frame % 3, b.position.getComponent(frame % 3) * 2)
      }
      const rows = moving.map((b, i) =>
        bodies.flatMap((q, j) => {
          if (!b.enabled || !q.enabled || (j >= offset && j <= offset + i)) return []
          const r = b.bound + q.bound + 2e-8
          return b.position
            .clone()
            .sub(q.position)
            .toArray()
            .every((x) => Math.abs(x) <= r)
            ? [j]
            : []
        }),
      )
      const expected = rows.flat().length > moving.length * 32 ? undefined : rows
      assert.deepEqual(old(), expected)
      for (const sweep of sweeps) {
        const packed = sweep()
        const actual =
          packed && moving.map((_, i) => Array.from(packed.subarray(packed[i], packed[i + 1])))
        assert.deepEqual(actual, expected)
      }
    }
  }
})

function verifyDesktopGame(scene: unknown, demo: unknown) {
  if (process.env.TEST_DESKTOP) {
    const file = join(home, 'scene.json'),
      replayFile = join(home, 'replay.json')
    writeFileSync(file, JSON.stringify(scene))
    writeFileSync(replayFile, JSON.stringify(demo))
    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'tools/desktop.mjs', '--game', file, replayFile, home],
      { stdio: 'inherit' },
    )
    execFileSync(process.execPath, ['tools/desktop-game-test.mjs', home, '--native'], {
      stdio: 'inherit',
    })
  }
}

test('a 65-body contact win runs in the native addon and packaged WASM game', async (t) => {
  const parts: Record<string, unknown> = {},
    bodies: Record<string, unknown> = {}
  for (let i = 0; i < 65; i++) {
    const id = 'ball' + i
    parts[id] = {
      shape: 'sphere',
      material: 'brass',
      dimensions: [4, 4, 4],
      position:
        i === 0 ? [-24, 0, 0] : i === 1 ? [0, 0, 0] : [(i % 10) * 8, 12 + Math.floor(i / 10) * 8, 0],
    }
    bodies[id] = {
      shape: 'sphere',
      type: 'dynamic',
      velocity: i === 0 ? [100, 0, 0] : [0, 0, 0],
      ccd: i === 0,
    }
  }
  const scene = {
    ...example,
    parts,
    physics: { backend: 'native', gravity: [0, 0, 0], dt: 0.01, bodies },
    game: {
      mode: 'sandbox',
      player: 'ball0',
      instructions: 'Meet the other ball.',
      entities: {},
      goal: 1,
      rules: [
        {
          on: { type: 'contact', entity: 'ball0', other: 'ball1' },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  }
  const frame = evaluate(scene)
  const world = await openPhysics(frame)
  t.after(() => world.free())
  world.step()
  assert.equal(world.diagnostics()?.broadphase, 'rust-node')
  assert.ok(world.diagnostics()!.sweepPasses > 0)
  const demo = { inputs: [{ ticks: 40, x: 0, y: 0 }] }
  const result = await replay(frame, demo.inputs)
  assert.equal(result.status, 'won')
  assert.equal(result.ticks, 20)
  if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
  verifyDesktopGame(scene, demo)
})

test('held directional input transmits impulses to a heavier crate', async (t) => {
  const frame = evaluate(cargo)
  const result = await replay(frame, route.inputs)
  assert.equal(result.status, 'won')
  assert.equal(result.ticks, 165)
  const idle = await replay(frame, [{ ticks: 240, x: 0, y: 0 }])
  assert.notEqual(idle.status, 'won')
  if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, route)
  verifyDesktopGame(cargo, route)
})

test('a timed force wins after coasting with rotation locked', async (t) => {
  const scene = {
    ...example,
    name: 'Coast to the stop',
    parts: {
      player: { shape: 'box', material: 'brass', dimensions: [4, 4, 4], position: [-20, 0, 0] },
      stop: { shape: 'box', material: 'slate', dimensions: [4, 10, 10], position: [4, 0, 0] },
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      dt: 0.01,
      substeps: 2,
      bodies: {
        player: { shape: 'box', type: 'dynamic', rotationAxis: 'locked', mass: 1 },
        stop: { shape: 'box', type: 'fixed' },
      },
      forces: [{ target: 'player', start: 2, end: 3, newtons: [5, 0, 0], at: { local: [0, 1, 0] } }],
    },
    game: {
      mode: 'sandbox',
      player: 'player',
      instructions: 'Reach the stop.',
      entities: {},
      goal: 1,
      rules: [
        {
          on: { type: 'contact', entity: 'player', other: 'stop' },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  }
  const demo = { inputs: [{ ticks: 40, x: 0, y: 0 }] }
  const frame = evaluate(scene)
  const result = await replay(frame, demo.inputs)
  assert.equal(result.status, 'won')
  // One idle tick, two accelerating ticks (1 mm), 19 coasting ticks (19 mm).
  assert.equal(result.ticks, 22)
  const control = await replay(
    evaluate({ ...scene, physics: { ...scene.physics, forces: [] } }),
    demo.inputs,
  )
  assert.notEqual(control.status, 'won')
  if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
  verifyDesktopGame(scene, demo)
})

test('native and wasm normal solves agree on sparse chains, caps and redundant hard locks', () => {
  const browser = wasmNormal(wasm)
  function compare(packet: Float64Array, refine = false) {
    const copy = packet.slice()
    const peak = solveNormal(packet, refine)
    assert.equal(browser(copy, refine), peak)
    if (peak >= 0) assert.deepEqual(copy, packet)
    return peak
  }
  for (const n of [2, 17, 511, 3]) {
    const at = 2 + 23 * n
    const packet = new Float64Array(at + 4 * n)
    packet[0] = n
    for (let i = 0; i < n; i++) {
      packet.set([i + 1, i + 2, 1, 1, 1], 2 + 23 * i)
      packet[2 + 23 * i + 19] = -1
    }
    packet[at + n] = 1
    assert.equal(compare(packet), 2 * n - 1)
    for (let i = 0; i < n; i++) assert.ok(Math.abs(packet[at + 2 * n + i] - (n - i) / (n + 1)) < 1e-10)
    packet[at + n] = 1e-8
    assert.equal(compare(packet, true), 2 * n - 1)
  }
  const lock = new Float64Array(56)
  lock[0] = 2
  for (const i of [2, 25]) {
    lock.set([1, 0, 1, 0, 1], i)
    lock.set([Infinity, 1], i + 19)
  }
  lock.set([1, 1], 50)
  assert.equal(compare(lock), 3)
  lock[51] = 2
  assert.equal(compare(lock), -1)
  lock[21] = 0.25
  lock[22] = 0
  lock[25] = 2
  assert.equal(compare(lock), 2) // Independent rows have no off-diagonal entry.
  assert.deepEqual([...lock.slice(-4)], [0.25, 2, 0, 1])
})

test('three touching unit masses share velocity through a two-contact normal block', () => {
  for (const prepared of [false, true])
    for (const friction of [0, 0.4]) {
      const bodies = [sphere(1, -3), sphere(1, 0), sphere(1, 0)]
      const rows = [0, 1].map((i) =>
        constraint(bodies[i], bodies[i + 1], new Vector3(), new Vector3(1, 0, 0), friction, 0, 0),
      )
      const stats = { peakFactorEntries: 0 }
      const solved = prepared ? prepareNormalRefinement(rows, stats)?.() : refineNormals(rows, stats)
      assert.equal(solved, true)
      assert.equal(stats.peakFactorEntries, 3)
      for (const body of bodies) assert.ok(Math.abs(body.velocity.x + 1) < 1e-12)
    }
})

test('normal preparation checks both tangent directions and invalidates cached geometry', () => {
  const browser = wasmNormal(wasm)
  for (const run of [solveNormal, browser]) {
    const p = new Float64Array(94)
    p.set([2, 1])
    p.set([1, 0, 1, 0, 1], 2)
    p.set([-1, 0, 0, 1], 21)
    p.set([1, 0, 1, 0, 0, 1, 0], 25)
    p.set([1, 0, 1, 0, 0, 0, 1], 44)
    p.set([2, 1, 1, 1, 1], 63)
    p[82] = -1
    assert.equal(run(p, false), 0)
    for (const offset of [68, 69]) {
      p[offset] = 1
      assert.equal(run(p, false), -1)
      p[offset] = 0
    }
    p[1] = 0
    p[88] = 1
    assert.equal(run(p, false), 3)
    assert.ok(Math.abs(p[90] - 2) < 1e-12)
    p[84] = 1
    assert.equal(run(p, false), 3)
    assert.ok(Math.abs(p[90] - 1.5) < 1e-12)
  }
})

test('the shared response reconstructs off-axis linear and angular coupling for either endpoint', () => {
  const a = sphere(2, 0),
    b = sphere(3, 0)
  a.invInertia.set(0.2, 0.4, 0.7)
  a.orientation.setFromAxisAngle(new Vector3(1, 2, -3).normalize(), 1.3)
  a.inverse.copy(a.orientation).invert()
  const ra = new Vector3(-4, 0.5, 2),
    rb = new Vector3(1, 5, -1)
  const rows = [
    impulseRow(a, b, ra, rb, new Vector3(1, 2, 3).normalize()),
    impulseRow(b, a, rb, ra, new Vector3(3, -1, 1).normalize()),
  ]

  rows[0].correct(2)
  rows[1].correct(-3)
  // Both endpoints are shared in reverse order. Each cross term must
  // contribute once. Recover the applied loads from measured velocities.
  const normal = new Float64Array(56)
  normal[0] = 2
  const bodies = new Map<typeof a, number>()
  for (const [i, row] of rows.entries()) {
    row.packAxis(normal, 2 + 23 * i, bodies)
    normal[21 + 23 * i] = Infinity
    normal[50 + i] = row.speed()
  }
  const copyNormal = normal.slice()
  assert.equal(solveNormal(normal, false), 3)
  assert.equal(wasmNormal(wasm)(copyNormal, false), 3)
  assert.deepEqual(copyNormal, normal)
  assert.ok(Math.abs(normal[52] - 2) < 1e-12 && Math.abs(normal[53] + 3) < 1e-12)
  const browser = wasmFriction(wasm)
  for (const hub of [a, b]) {
    const packet = new Float64Array(4 + 25 * 2)
    packet.set([2, 2, 1, 1])
    const ids = new Map([[hub, 1]])
    for (const [i, row] of rows.entries()) {
      row.packAxis(packet, 4 + 22 * i, ids)
      packet[4 + 22 * i + 20] = Infinity
      packet[50 + i] = -row.speed()
    }
    const copy = packet.slice()
    assert.ok(solveFriction(packet, false) > 0)
    assert.ok(browser(copy, false) > 0)
    assert.deepEqual(copy, packet)
    assert.ok(Math.abs(packet[52] - 2) < 1e-12 && Math.abs(packet[53] + 3) < 1e-12)
  }
})

test('native and wasm Coulomb disks match analytic two-axis sliding and sticking impulses', () => {
  const browser = wasmFriction(wasm)
  for (const shared of [0, 1, 2]) {
    for (const mu of [0, 0.125, 0.5, 1, 2]) {
      for (const slip of [0, 0.01, 1, 5, 50]) {
        const packet = new Float64Array(79)
        packet.set([3, 2, shared, 1])
        for (let i = 0; i < 3; i++) {
          const at = 4 + 22 * i
          packet.set([1, 2, 1, 1], at)
          packet[at + 4 + i] = 1
        }
        packet.set([1, mu, 0.5], 23)
        packet.set([-2, 0.6 * slip, -0.8 * slip], 73)
        const copy = packet.slice()
        const peak = solveFriction(packet, false)
        assert.ok(peak > 0)
        assert.equal(browser(copy, false), peak)
        const tangent = Math.min(mu, slip / 2)
        for (const [i, value] of [1, -0.6 * tangent, 0.8 * tangent].entries()) {
          assert.ok(Math.abs(packet[76 + i] - value) < 1e-12)
          assert.ok(Math.abs(copy[76 + i] - value) < 1e-12)
        }
      }
    }
  }
})

test('batched native and wasm impulses match scalar rows with spin, moving supports and pass limits', () => {
  const native = contactRelaxation(),
    web = contactRelaxation(wasm)
  for (const axis of [-1, 0, 1, 2])
    for (const n of [1, 8, 128, 3]) {
      for (const limit of [1, 7, 64]) {
        for (const mu of [0, 0.45]) {
          const make = () => {
            const bodies = Array.from({ length: n + 1 }, (_, i) => {
              const b = sphere((i % 4) + 1, i * 1.25)
              b.velocity.y = Math.cos(i) * 2
              b.velocity.z = Math.sin(i)
              if (axis >= 0) b.velocity.setComponent(axis, i * 1.25)
              b.spin.set(0.25, 0.1, -0.25)
              if (i === n) {
                b.invMass = 0
                b.invInertia.set(0, 0, 0)
              }
              return b
            })
            const rows = bodies
              .slice(0, -1)
              .map((b, i) =>
                constraint(
                  b,
                  bodies[i + 1],
                  new Vector3(),
                  axis < 0
                    ? new Vector3(1, 0.1 * Math.sin(i), 0.05).normalize()
                    : new Vector3().setComponent(axis, 1),
                  mu,
                  0.3,
                  0,
                ),
              )
            return { bodies, rows }
          }
          const collect = ({ rows, bodies }: ReturnType<typeof make>) => [
            ...rows.flatMap((r) => [r.normal.total(), r.u.total(), r.v.total()]),
            ...bodies.flatMap((b) => [...b.velocity.toArray(), ...b.spin.toArray()]),
          ]
          const reference = make()
          const omega = mu ? 1 : 1.7
          let passes = 0,
            pending: number[] = []
          for (const friction of [false, true]) {
            for (let k = 0; k < (friction ? limit : 3); k++) {
              if (friction) passes++
              pending = []
              reference.rows.forEach((row, i) => {
                if (row(friction, friction ? omega : 1) >= 1e-11) pending.push(i)
              })
              if (!pending.length) break
            }
          }
          const expected = collect(reference)
          let previous: number[] | undefined
          for (const solver of [native, web]) {
            const scene = make()
            const stats = { velocityPasses: 0 }
            const result = solver(scene.rows, limit, stats, 3, omega)
            assert.deepEqual(
              [...(result ?? [])].map((r) => scene.rows.indexOf(r)),
              pending,
            )
            assert.equal(stats.velocityPasses, passes)
            const actual = collect(scene)
            if (previous) assert.deepEqual(actual, previous)
            previous = actual
            actual.forEach((x, i) =>
              assert.ok(Math.abs(x - expected[i]) < 1e-9 * Math.max(1, Math.abs(x))),
            )
          }
        }
      }
    }
})

test('Rust tick grid combines predicted motion, spring error and motor limits identically on both hosts', () => {
  const size = 16 + 46 + 12
  const native = fixedBatch('schedule_v2', size)
  const browser = fixedBatch('schedule_v2', size, wasm)
  const p = native.packet
  function check(expected: number[], status = 0) {
    browser.packet.set(p)
    assert.equal(native.run(), status)
    assert.equal(browser.run(), status)
    assert.deepEqual(browser.packet, p)
    if (!status) assert.deepEqual([...p.slice(4, 7)], expected)
  }
  p.set([1, 0, 1, 1])
  const body = 16 + 22,
    motor = 16 + 46
  p[body] = 10
  p[body + 12] = 7
  p.set([1, 100, 0.1, 0, 1, 0], motor)
  check([2, 10, 0])
  p[motor + 5] = 1
  check([2, 2, 1])
  p[body + 18] = 10
  check([3, 3, 1])
  p.set([10, -1, 0.1, 0.1, 0, 1, 1, 2], motor)
  check([3, 10, 0])
  p[motor + 7] = 3
  check([3, 3, 1])
  p.set([1, 0, 1.1], motor + 9)
  check([3, 10, 0])
  p[body + 18] = 2000
  check([], -2)
})

test('Rust scheduler consumes repeated hits inside a motor cell and reaches the exact tick boundary', () => {
  const hosts = [fixedBatch('schedule_v2', 28), fixedBatch('schedule_v2', 28, wasm)]
  for (const { packet } of hosts) {
    packet.set([0.25, 0, 1, 0])
    packet.set([16, 0, -1], 16)
  }
  function command(mode: number, fraction = 1, expected = 0) {
    for (const host of hosts) {
      host.packet.set([mode, fraction], 7)
      assert.equal(host.run(), expected)
    }
    assert.deepEqual(hosts[0].packet, hosts[1].packet)
  }
  command(0)
  let elapsed = 0
  for (const [i, end] of [1, 1.25, 1.625, 2, 3, 3.75, 4].entries()) {
    if (i) command(2)
    if (i === 1) command(1, 0.25)
    if (i === 2) command(1, 0.5)
    if (i === 5) command(1, 0.75)
    const p = hosts[0].packet
    assert.equal(p[10], elapsed)
    assert.equal(p[12], i + 1)
    assert.equal(p[13], end)
    assert.equal(p[14], (end - elapsed) / 16)
    assert.equal(p[15], end / 4)
    elapsed = end
  }
  command(2, 1, 1)
  command(0)
  command(1, 0, -2)
  command(1, Number.NaN, -1)
  command(1, 1)
  assert.deepEqual([...hosts[0].packet.slice(10, 16)], [0, 1, 1, 1, 1 / 16, 0.25])
})

test('native and WebAssembly crossings share curved paths, cast distances and asymmetric triangle projections', () => {
  const native = fixedBatch('crossing_v1', 24)
  const browser = fixedBatch('crossing_v1', 24, wasm)
  function check(input: number[], expected?: number) {
    native.packet.fill(0)
    native.packet.set(input)
    browser.packet.set(native.packet)
    const status = native.run()
    assert.equal(browser.run(), status)
    assert.deepEqual(browser.packet, native.packet)
    assert.equal(status, expected === undefined ? 0 : 1)
    if (expected !== undefined) assert.ok(Math.abs(native.packet[23] - expected) < 1e-12)
  }
  check([0, 2, 0, 0, -4, 0, 0, 4, 0, 0, 1, 0, 1], 0.5)
  check([1, 8, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 8, 2, 1, 1], 5)
  for (const mode of [4, 5]) {
    check([mode, 0, 0, 0, 0, 0, 8, 0, 0, 0, 1, 1, 1, -3, -3, 4, 3, -3, 4, 0, 3, 4], 3 / 8)
  }
  // Two unit prisms along Z and X, common perpendicular Y.
  const prism = [0, 1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 1, 1]
  check([6, 0, 4, 0, 0, -8, 0, 0, 0, 0, ...prism], 0.25)
  check([6, 0, 4, 0, 0, -4, 0, 0, 0, 0, ...prism])
  check([7, 0, 4, 0, 0, -4, 0, 0, 0, 0, ...prism], 0.5)
})

test('cylinder support planes advance and report local clearance on both Rust targets', () => {
  const host = fixedBatch('crossing_v1', 24)
  const browser = fixedBatch('crossing_v1', 24, wasm)
  function solve(mode: number, data: number[], expected: number) {
    host.packet.fill(0)
    host.packet.set([mode, 4, 0, 0, -8, 0, 0, 0, 0, 0, 1, 1, ...data])
    browser.packet.set(host.packet)
    assert.equal(host.run(), 1)
    assert.equal(browser.run(), 1)
    assert.deepEqual(host.packet, browser.packet)
    assert.ok(Math.abs(host.packet[23] - expected) < 1e-13)
  }
  solve(8, [0.5, 0, 0], 2.5 / 8)
  solve(9, [0, 1, 1], 0.25)
  const s = Math.SQRT1_2
  const tilted = [s, s, 0, -s, s, 0, 0, 0, 1]
  solve(10, tilted, (3 - Math.SQRT2) / 8)
  solve(12, tilted, 3 - Math.SQRT2)
  assert.deepEqual([...host.packet.slice(4, 7)], [1, 0, 0])
  host.packet[20] = NaN
  assert.equal(host.run(), -1)
  host.packet[0] = 8
  host.packet[4] = -8 // Restore velocity after the gap query returned its normal.
  host.packet.fill(0, 12, 15)
  assert.equal(host.run(), 1)
})

test('Rust world selects the first primitive while paging deferred pairs identically in WebAssembly', () => {
  const n = 256,
    fixed = 64
  const start = 7 + n * 21
  const size = start + 32 * (n - fixed)
  const host = fixedBatch('earliest_v2', size)
  const browser = fixedBatch('earliest_v2', size, wasm)
  const p = host.packet
  p.set([fixed, n, 0])
  for (let i = 0; i < n; i++) {
    const at = 7 + 21 * i
    p.set([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, i, 65537, i < fixed ? 2 : 1, 10], at)
    if (i >= fixed) {
      p[at] = -4
      p[at + 10] = 8
    }
  }
  p[7 + 19] = 0
  const expected: number[] = []
  for (let i = fixed; i < n; i++) for (let j = 1; j < fixed; j++) expected.push(i * n + j)
  const deferred: number[] = []
  browser.packet.set(p)
  let pages = 0
  do {
    const count = host.run()
    assert.ok(count > 0)
    assert.equal(browser.run(), count)
    assert.deepEqual(browser.packet, p)
    assert.equal(p[5], 0.25)
    if (pages === 0) assert.equal(p[6], fixed * n)
    deferred.push(...p.subarray(start, start + count))
    assert.ok(++pages <= 2)
  } while (p[4])
  assert.equal(pages, 2)
  assert.deepEqual(deferred, expected)
  // Reuse the packet after changing all positions and disabling the primitive.
  p[7 + 20] = -1
  for (let i = 0; i < n; i++) p[7 + i * 21] = i * 100
  browser.packet.set(p)
  assert.equal(host.run(), 0)
  assert.equal(browser.run(), 0)
  assert.deepEqual(browser.packet, p)
  assert.equal(p[6], -1)
})

test('world dispatch matches on native and WebAssembly for all primitive orderings and both endpoint policies', () => {
  const host = fixedBatch('earliest_v2', 7 + 42 + 32)
  const browser = fixedBatch('earliest_v2', host.packet.length, wasm)
  const p = host.packet
  for (const a of ['sphere', 'box', 'cylinder']) {
    for (const b of ['sphere', 'box', 'cylinder']) {
      for (const entry of [0, 1]) {
        p.fill(0)
        p.set([1, 2, entry])
        for (const [i, shape] of [a, b].entries()) {
          const at = 7 + 21 * i
          const flags = i | (shape === 'cylinder' ? 8 : 0)
          p.set(
            [
              i * 5,
              0,
              0,
              0,
              0,
              0,
              1,
              1,
              1,
              1,
              -i * (entry ? 5 : 10),
              0,
              0,
              0,
              0,
              0,
              shape === 'sphere' ? 1 : 0,
              i,
              65537,
              flags,
              12,
            ],
            at,
          )
          if (i === 1)
            new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.78).toArray(p, at + 3)
        }
        browser.packet.set(p)
        assert.equal(host.run(), 0)
        assert.equal(browser.run(), 0)
        assert.deepEqual(browser.packet, p)
        assert.equal(p[6], 2, a + '/' + b)
        assert.ok(p[5] > 0 && p[5] < 1)
        // Start in contact. Relative travel 4t - 8t² reaches maximum
        // separation at 1/4 and the original contact at 1/2.
        const at = 7 + 21
        p.set([2, 0, 0, 0, 0, 0, 1], at)
        p[at + 10] = 4
        p[at + 13] = -8
        browser.packet.set(p)
        assert.equal(host.run(), 0)
        assert.equal(browser.run(), 0)
        assert.deepEqual(browser.packet, p)
        assert.equal(p[6], entry ? -4 : -1, a + '/' + b)
        assert.equal(p[5], entry ? 0.25 : 1)
      }
    }
  }
})

test('deferred mesh ties use the same fixed-first ordering as primitive witnesses', () => {
  function collider(owner: string, x: number, dynamic = false, mesh = false) {
    return {
      instance: {
        owner,
        config: { type: dynamic ? 'dynamic' : 'fixed', ccd: true },
        half: new Vector3(1, 1, 1),
        contactMesh: mesh
          ? { positions: [0, -4, -4, 0, 4, -4, 0, 0, 4], indices: [0, 1, 2] }
          : undefined,
      },
      enabled: true,
      groups: 65537,
      bound: mesh ? 6 : 1,
      radius: mesh ? 0 : 1,
      position: new Vector3(x, 0, 0),
      orientation: new Quaternion(),
      inverse: new Quaternion(),
      invMass: dynamic ? 1 : 0,
      velocity: new Vector3(dynamic ? 8 : 0, 0, 0),
      acceleration: new Vector3(),
      spin: new Vector3(),
    } as Body
  }
  const ball = collider('moving', -4, true),
    support = collider('stop', 1),
    mesh = collider('panel', 0, false, true)
  const pose = () => {
    throw Error('Stationary support requested a pose')
  }
  for (const fixed of [
    [support, mesh],
    [mesh, support],
  ]) {
    const run = rigidCrossings(fixed, [ball], (b) => b)!
    const impact = run(1, pose, true)!
    assert.equal(impact.fraction, 3 / 8)
    assert.equal(impact.witness?.second, fixed[0] === mesh ? undefined : support)
    mesh.enabled = false
    assert.equal(run(1, pose, true)?.witness?.second, support)
    support.groups = 131074
    assert.equal(run(1, pose, true), undefined)
    mesh.enabled = true
    support.groups = 65537
    assert.equal(run(1, pose, false)?.witness, undefined)
  }
})

test('mesh index retains tied face order and skips degenerate faces on both hosts', () => {
  for (const module of [undefined, wasm]) {
    const batch = fixedBatch('mesh_v2', 36 + 9 + 11 * 9, module)
    batch.packet.set([0, 9, 9, 0, 0])
    batch.packet.set([0, 0, 0, 1, 0, 0, 0, 1, 0], 36)
    for (let i = 0; i < 9; i++) batch.packet.set(i === 3 ? [1, 1, 1] : [0, 1, 2], 45 + i * 3)
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[5], 8)
    batch.packet[0] = 1
    batch.packet.set([0.25, 0.25, 0], 6)
    batch.packet.set([1, 0.25], 15)
    assert.equal(batch.run(), 8)
    assert.deepEqual([...batch.packet.slice(72, 80)], [0, 1, 2, 4, 5, 6, 7, 8])
    batch.packet[0] = 2
    assert.equal(batch.run(), 2)
    assert.deepEqual([...batch.packet.slice(31, 35)], [0.25, 0, 0, 1])
    batch.packet[0] = 3
    batch.packet[8] = 1
    batch.packet[11] = -2
    batch.packet[15] = 3
    assert.equal(batch.run(), 1)
    assert.ok(Math.abs(batch.packet[31] - 0.375) < 1e-12)
    batch.packet[11] = -1
    assert.equal(batch.run(), 0)
    batch.packet[3] = 2
    assert.equal(batch.run(), -1)
  }
})

test('mesh patches span both sides of a seam with identical world supports on both targets', () => {
  for (const cylinder of [0, 1]) {
    const results = [undefined, wasm].map((module) => {
      const batch = fixedBatch('mesh_v2', 36 + 12 + 22, module)
      batch.packet.set([0, 12, 2, 0, 0])
      batch.packet.set([-3, -3, 0, 3, -3, 0, 3, 3, 0, -3, 3, 0, 0, 1, 2, 0, 2, 3], 36)
      assert.equal(batch.run(), 0)
      const row = batch.packet
      row[0] = 4
      row.set([0, 0, 0.375], 6)
      row.set([1, 0, 0, 0], 9)
      row[15] = 2
      row.set([0, 0, 0, 1], 17)
      row.set([1, 1, 0.5], 21)
      row.set([10, 20, 30], 24)
      row[30] = cylinder
      assert.equal(batch.run(), 4)
      assert.equal(batch.packet[31], 0.125)
      const n = new Vector3().fromArray(batch.packet, 32)
      assert.ok(n.distanceTo(new Vector3(0, 0, -1)) < 1e-12)
      const points = Array.from({ length: 4 }, (_, i) =>
        new Vector3().fromArray(batch.packet, 6 + 3 * i),
      )
      for (const p of points) {
        assert.equal(p.z, 30.375)
        assert.ok(Math.abs(Math.hypot(p.x - 10, p.y - 20) - (cylinder ? 1 : Math.SQRT2)) < 1e-10)
      }
      assert.ok(points.some((p) => p.x - 10 + p.y - 20 > 0.5))
      assert.ok(points.some((p) => p.x - 10 + p.y - 20 < -0.5))
      return points
    })
    assert.deepEqual(results[0], results[1])
  }
})

test('sweep across one face defers to a separate endpoint contact for both solids', () => {
  for (const module of [undefined, wasm]) {
    const batch = fixedBatch('mesh_v2', 36 + 18 + 22, module)
    batch.packet.set([0, 18, 2, 0, 0])
    batch.packet.set(
      [-3, -3, 0, 3, -3, 0, 0, 3, 0, -3, -3, -2, 3, -3, -2, 0, 3, -2, 0, 1, 2, 3, 4, 5],
      36,
    )
    assert.equal(batch.run(), 0)
    for (const cylinder of [0, 1]) {
      const row = batch.packet
      row[0] = 3
      row[8] = 2
      row[15] = 8
      row[20] = 1
      row.set([0.5, 0.5, 0.5], 21)
      row[30] = cylinder
      row[11] = row[26] = -4
      assert.equal(batch.run(), 0)
      row[0] = 5
      assert.equal(batch.run(), 1)
      assert.ok(Math.abs(batch.packet[31] - 0.375) < 1e-7)
      row[0] = 3
      row[11] = row[26] = -3
      assert.equal(batch.run(), 1)
      assert.ok(Math.abs(batch.packet[31] - 0.5) < 1e-7)
      row[0] = 5
      row[8] = 0.5
      row[11] = row[26] = 1
      row[14] = row[29] = -2
      for (const radius of [0, 0.5]) {
        row[16] = radius
        assert.equal(batch.run(), 1)
        assert.equal(batch.packet[31], 0.25)
      }
      row[16] = row[14] = row[29] = 0
    }
  }
})

test('mesh rotation probes use prism and box supports consistent with their gaps', () => {
  for (const module of [undefined, wasm]) {
    const query = fixedBatch('crossing_v1', 24, module)
    for (const cylinder of [0, 1]) {
      const row = query.packet
      row[0] = 13 + cylinder
      row.set([1, 1, 0.5], 10)
      row.set([-3, -3, -2, 3, -3, -2, 0, 3, -2], 13)
      assert.equal(query.run(), 1)
      assert.equal(query.packet[23], 1.5)
      assert.equal(query.packet[6], 1)
      row[0] = 15 + cylinder
      row.set([Math.SQRT1_2, Math.SQRT1_2, 0], 1)
      assert.equal(query.run(), 1)
      assert.ok(Math.abs(query.packet[23] - (cylinder ? 1 : Math.SQRT2)) < 1e-12)
    }
  }
})

test('cylinder contacts, directional support and arc bounds agree across native and WASM', () => {
  const hosts = [fixedBatch('cylinders_v1', 30), fixedBatch('cylinders_v1', 30, wasm)]
  function compare(mode: number, values: number[], expected: number) {
    const outputs = hosts.map((batch) => {
      batch.packet.set([mode, ...values])
      assert.equal(batch.run(), expected)
      return [...batch.packet.slice(14)]
    })
    assert.deepEqual(outputs[0], outputs[1])
    return outputs[0]
  }
  const side = [1.75, 0, 0, 0, 0, 1, 1, 1, 0, 0, -1, 1, 1]
  assert.deepEqual(compare(0, side, 2).slice(0, 10), [1, 0, 0, 0.25, 0.875, 0, 1, 0.875, 0, -1])
  assert.equal(compare(1, side, 1)[3], -0.25)
  assert.equal(compare(2, [1, 0, 0, ...side.slice(3)], 1)[3], 2)
  assert.equal(compare(3, [1e-6, 0, 0, -1e-6, 0, 0, 1, 0, 0, 2], 1)[3], Infinity)
  // A preferred cap normal leaves an empty clipped rim in this near-parallel
  // case from the differential corpus. The exact minimum has a valid patch.
  const tilted = [
    1.0983982260804623, 0.3072665815707296, 0.9066890187095851, -0.879583182363679, -0.4161280807598197,
    0.2305880432852752, 0.5064198758918792, 0.5913476899731904, -0.87958318715371, -0.4161280751607445,
    0.23058803511790346, 1.24972059763968, 0.3482225574553013,
  ]
  const gap = compare(1, tilted, 1)
  assert.ok(Math.abs(gap[3] + 0.05464702885122197) < 1e-12)
  const counts = hosts.map((batch) => {
    batch.packet[0] = 0
    return batch.run()
  })
  assert.ok(counts[0] > 0)
  const patch = compare(0, tilted, counts[0])
  assert.ok(Math.abs(patch[3] + gap[3]) < 1e-12)
  for (let i = 0; i < counts[0]; i++) {
    const point = new Vector3().fromArray(patch, 4 + i * 3)
    const n = new Vector3().fromArray(patch)
    for (const [axisAt, sign] of [
      [3, -1],
      [8, 1],
    ]) {
      const axis = new Vector3().fromArray(tilted, axisAt)
      const q = point.clone().addScaledVector(n, (sign * patch[3]) / 2)
      if (sign < 0) q.sub(new Vector3().fromArray(tilted))
      assert.ok(Math.abs(q.dot(axis)) <= tilted[axisAt + 4] + 1e-7)
      assert.ok(q.cross(axis).length() <= tilted[axisAt + 3] + 1e-7)
    }
  }
})

test('discrete pass preserves fixed-first contacts on native and WASM across pages and dense overflow', () => {
  for (const dense of [false, true]) {
    const fixed = 90,
      n = 180,
      stride = 23,
      header = 12,
      record = 59
    const output = header + stride * n + 1 + 32 * (n - fixed)
    const hosts = [
      fixedBatch('contacts_v3', output + 3 * record),
      fixedBatch('contacts_v3', output + 3 * record, wasm),
    ]
    for (const host of hosts) {
      const row = host.packet
      row.set([fixed, n, 1, 0, 0.01, -1])
      // Disable one, mask another, and exclude one joint and one owner pair.
      row[header + stride * n] = (fixed + 3) * n + 3
      for (let i = 0; i < n; i++) {
        const lane = i % fixed,
          at = header + i * stride,
          moving = i >= fixed
        const kind = moving ? Math.floor(lane / 3) % 3 : lane % 3
        row.set(
          [
            lane * 10,
            0,
            moving ? 1.75 : 0,
            0,
            0,
            0,
            1,
            1,
            1,
            1,
            kind,
            i === fixed + 4 ? 4 : i,
            i === fixed + 2 ? 131074 : 65537,
            Number(moving),
            0,
            0,
            moving ? -1 : 0,
            0,
            0.5,
            Number(kind === 1),
            i,
            moving ? 1.5 : 0.25,
            i === fixed + 1 ? -1 : dense ? 2000 : 2,
          ],
          at,
        )
      }
    }
    const lanes = []
    let checks = 0
    for (let page = 0; page < 40; page++) {
      const count = hosts[0].run()
      assert.equal(hosts[1].run(), count)
      assert.ok(count >= 0 && count <= 3)
      const row = hosts[0].packet
      assert.deepEqual(hosts[1].packet, row)
      assert.equal(row[6], dense ? -1 : 89)
      checks += row[7]
      for (let k = 0; k < count; k++) {
        const at = output + k * record,
          j = row[at + 1]
        lanes.push(j)
        assert.equal(row[at], fixed + j)
        assert.ok(row[at + 2] > 0)
        assert.equal(row[at + 3], 0.375)
        assert.deepEqual([...row.slice(at + 56, at + 59)], [0.875, 0, 1])
        assert.equal(row[header + (fixed + j) * stride + 2], 2.125)
      }
      if (row[5] === -2) break
    }
    assert.deepEqual(
      lanes,
      Array.from({ length: 90 }, (_, i) => i).filter((i) => i === 0 || i >= 5),
    )
    assert.equal(hosts[0].packet[5], -2)
    assert.equal(dense ? checks > 1000 : checks === 86, true)
  }
})

test('deferred mesh resumes with inline speed-dependent corrections', () => {
  for (const module of [undefined, wasm]) {
    const mover = 12 + 3 * 23,
      materials = mover + 23,
      event = materials + 5
    const batch = fixedBatch('contacts_v3', event + 4 * 59, module)
    batch.packet.set([3, 4, 0, 0, 0.01, -1, 0, 0, 0, 0, 5])
    batch.packet.set([2, 0, 0, 100, 1], materials)
    for (let i = 0; i < 4; i++) {
      const m = Number(i === 3)
      batch.packet.set(
        [
          [0, 3.75, -0.4, 1.5][i],
          0,
          0,
          0,
          0,
          0,
          1,
          1,
          1,
          1,
          i === 0 ? 3 : 1,
          i,
          65537,
          m,
          m,
          0,
          0,
          0,
          i === 1 ? -1 : m,
          1,
          i,
          i * 0.5,
          1,
        ],
        12 + 23 * i,
      )
    }
    assert.equal(batch.run(), 1)
    assert.equal(batch.packet[event + 2], -1)
    batch.packet.set([1, 0, 0, 0.5], event + 4)
    batch.packet[11] = 1
    const cursor = batch.packet[5]
    assert.equal(batch.run(), 1)
    assert.equal(batch.packet[5], cursor)
    assert.equal(batch.packet[mover], 2)
    assert.deepEqual([...batch.packet.slice(event + 56, event + 59)], [0.75, 0, 1])
    assert.equal(batch.packet[event + 3], 0.5)
    assert.equal(batch.run(), 2)
    assert.equal(batch.packet[event + 1], 1)
    assert.equal(batch.packet[event + 3], 0.5)
    assert.equal(batch.packet[event + 7], 0.25)
    assert.equal(batch.packet[event + 59 + 1], 2)
    assert.ok(Math.abs(batch.packet[mover] - 1.6) < 1e-12)
    assert.equal(batch.packet[5], -2)
  }
})

test('a compound hit moves the other collider into contact across page boundaries', () => {
  for (const module of [undefined, wasm])
    for (const slots of [1, 2]) {
      const event = 12 + 4 * 23
      const batch = fixedBatch('contacts_v3', event + slots * 59, module)
      batch.packet.set([2, 4, 0, 0, 0.01, -1])
      for (let i = 0; i < 4; i++) {
        batch.packet.set(
          [
            [0, 8.75, 1.5, 6.5][i],
            0,
            0,
            0,
            0,
            0,
            1,
            1,
            1,
            1,
            1,
            Math.min(i, 2),
            65537,
            Number(i >= 2),
            0,
            0,
            0,
            0,
            0,
            1,
            [0, 1, 3, 2][i],
            i,
            1,
          ],
          12 + 23 * i,
        )
      }
      assert.equal(batch.run(), slots)
      assert.equal(batch.packet[event + 3], 0.5)
      assert.equal(batch.packet[event + 56], 1)
      if (slots === 1) assert.equal(batch.run(), 1)
      assert.equal(batch.packet[event + (slots - 1) * 59 + 3], 0.25)
      assert.equal(batch.packet[event + (slots - 1) * 59 + 56], 2)
      assert.equal(batch.packet[12 + 2 * 23], 1.75)
      assert.equal(batch.packet[12 + 3 * 23], 6.75)
    }
})

test('Rust velocity targets agree on knots, spin speeds, separation and threshold equality', () => {
  const speeds = [-300, -100, 0, 20, 100, 200, 300, 500]
  const materials = [2, 100, 0.8, 300, 0.4, 2, 0, 0.1, 200, 0.9]
  for (const module of [undefined, wasm]) {
    const offset = 2 + materials.length
    const batch = fixedBatch('targets_v1', offset + 5 * (speeds.length + 1), module)
    const p = batch.packet
    p.set([materials.length, speeds.length, ...materials])
    speeds.forEach((speed, i) => p.set([-1, -6, -speed, 20, -1], offset + 5 * i))
    p[p.length - 1] = 42
    assert.equal(batch.run(), speeds.length)
    const expected = [0, 0, 0, 0, 65, 150, 195, 325]
    expected.forEach((v, i) => assert.ok(Math.abs(batch.packet[offset + 5 * i + 4] - v) < 1e-10))
    assert.equal(batch.packet.at(-1), 42)
    p.set([0.25, 0.75, -60, 0, -1], offset)
    p[1] = 1
    assert.equal(batch.run(), 1)
    assert.equal(batch.packet[offset + 4], 30)
    for (const [index, value] of [
      [0, -1],
      [1, 20],
      [1, 1.1],
      [offset, -100],
      [offset + 1, 2],
      [offset + 2, NaN],
      [offset + 3, -1],
    ]) {
      const prev = p[index]
      p[index] = value
      assert.equal(batch.run(), -1)
      p[index] = prev
    }
  }
})

test('offline rebound reaches a second wall only after interpolated velocity response', async (t) => {
  const wall = (x: number) => ({
    shape: 'box',
    material: 'slate',
    dimensions: [2, 20, 20],
    position: [x, 0, 0],
  })
  const stop = { type: 'fixed', shape: 'box', friction: 0, restitution: 0.5 }
  const frame = evaluate({
    ...example,
    parts: {
      ball: { shape: 'sphere', material: 'brass', dimensions: [4, 4, 4], position: [0, 0, 0] },
      right: wall(13),
      left: wall(-8),
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      dt: 0.01,
      substeps: 1,
      bodies: {
        ball: {
          type: 'dynamic',
          shape: 'sphere',
          friction: 0,
          velocity: [100, 0, 0],
          restitution: 0,
          restitutionCurve: [
            { speedMmS: 50, restitution: 0.75 },
            { speedMmS: 150, restitution: 0.25 },
          ],
        },
        right: stop,
        left: stop,
      },
    },
    game: {
      mode: 'sandbox',
      player: 'ball',
      instructions: 'Bounce back.',
      entities: {},
      goal: 1,
      rules: [
        {
          on: { type: 'contact', entity: 'ball', other: 'left' },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  })
  const demo = { inputs: [{ ticks: 40, x: 0, y: 0 }] }
  const result = await replay(frame, demo.inputs)
  assert.equal(result.status, 'won')
  assert.equal(result.ticks, 40)
  if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
})

test('a glancing rebound hits the narrow target only with mixed surface friction', async (t) => {
  // 100 mm/s normal approach and e=0.5 gives a 150 mm/s normal change.
  // With mu=0.1, slip slows by 15 mm/s, placing y at 10 + 0.3 * 85.
  const shot = (friction: number) =>
    evaluate({
      ...example,
      parts: {
        ball: { shape: 'sphere', material: 'brass', dimensions: [4, 4, 4], position: [0, 0, 0] },
        bank: { shape: 'box', material: 'slate', dimensions: [2, 40, 10], position: [13, 10, 0] },
        target: { shape: 'box', material: 'rim', dimensions: [2, 1, 10], position: [-8, 35.5, 0] },
      },
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        dt: 0.01,
        substeps: 1,
        bodies: {
          ball: {
            type: 'dynamic',
            shape: 'sphere',
            friction: 0,
            velocity: [100, 100, 0],
            restitution: 0.5,
          },
          bank: { type: 'fixed', shape: 'box', friction, restitution: 0.5 },
          target: { type: 'fixed', shape: 'box', friction: 0 },
        },
      },
      game: {
        mode: 'sandbox',
        player: 'ball',
        instructions: 'Bank off the right wall.',
        entities: {},
        goal: 1,
        rules: [
          {
            on: { type: 'contact', entity: 'ball', other: 'target' },
            actions: [{ type: 'score', amount: 1 }],
          },
        ],
      },
    })
  const demo = { inputs: [{ ticks: 40, x: 0, y: 0 }] }
  const frame = shot(0.2)
  const result = await replay(frame, demo.inputs)
  assert.equal(result.status, 'won')
  assert.equal(result.ticks, 40)
  for (const friction of [0, 0.4]) assert.equal((await replay(shot(friction), demo.inputs)).won, false)
  if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
})

test('rolling pose batch preserves sliding motion and matches the no-slip midpoint on both hosts', () => {
  const run = (module?: WebAssembly.Module) => {
    const batch = fixedBatch('rolling_v3', 2 + 27 * 3, module)
    batch.packet.set([0.01, 3])
    for (let i = 0; i < 3; i++) {
      const row = 2 + 27 * i
      // Start from rest. A 7 mm/s free velocity becomes 5 mm/s after friction.
      batch.packet.set(
        [i === 2 ? 0 : 10, 0, 0, 1, 7, 0, -1, 0, 0, 0, 5, 0, 0, 0, 0.5, 0, 700, 0, -100, 0.035, 0, 10],
        row,
      )
      if (i === 1) batch.packet[row + 4] = 9
      const a = i === 2 ? -Math.PI / 4 : 0
      batch.packet.set([Math.sin(a), 0, 0, Math.cos(a)], row + 22)
    }
    assert.equal(batch.run(), 3)
    const p = batch.packet
    assert.ok(Math.abs(p[21] - 0.025) < 1e-15)
    assert.ok(Math.abs(p[25] - Math.sin(0.00125)) < 1e-15)
    assert.equal(p[21 + 27], 0.035)
    assert.equal(p[25 + 27], 0)
    assert.ok(Math.abs(p[21 + 54] - 0.025) < 1e-15)
    const snapshot = p.slice()
    p[1] = 4
    assert.equal(batch.run(), -1)
    return snapshot
  }
  assert.deepEqual(run(), run(wasm))
})

test('native and WASM distinguish slow impact from resting contact', () => {
  const mover = 12 + 23,
    event = mover + 23
  for (const module of [undefined, wasm]) {
    const batch = fixedBatch('contacts_v3', event + 59, module)
    for (const [travel, cutoff] of [
      [-0.001, 0],
      [0, 2],
    ]) {
      batch.packet.fill(0)
      batch.packet.set([1, 2, 0, 0, 0.01, -1])
      for (const i of [0, 1]) {
        const at = 12 + 23 * i
        batch.packet[at] = 2 * i
        batch.packet.set([1, 1, 1, 1, 1, i, 65537, i, travel * i, 0, 0, 2, 0.8, 1, i, 0, 1], at + 6)
      }
      assert.equal(batch.run(), 1)
      assert.equal(batch.packet[event + 57], cutoff)
    }
  }
})

test('rotation bounds agree across native and WASM for driven, free and loaded rotors', () => {
  const stride = motionLayout.properties + 12
  const host = fixedBatch('bounds_v1', 2 + 3 * stride)
  const browser = fixedBatch('bounds_v1', host.packet.length, wasm)
  const p = host.packet
  p.set([0.125, 3])
  for (let i = 0; i < 3; i++) {
    const at = 2 + i * stride
    p[at] = [4, 0, 2][i]
    p.set([1, 1, 1], at + 4)
    if (i === 2) {
      p.set([2, 0, 0, 0, 1, 0, 0, 0, 4, 0.5, 0, 0, 0, 1, 0, 0, 0, 0.25], at + 4)
    }
    p.set([0, 0, 0, 1, 3, 4, 0, 0, 0, i === 2 ? 2 : 0], at + motionLayout.properties)
  }
  browser.packet.set(p)
  assert.equal(host.run(), 0)
  assert.equal(browser.run(), 0)
  assert.deepEqual(browser.packet, p)
  for (const i of [1, 2]) assert.deepEqual([...p.slice(i * stride, i * stride + 2)], [0.625, 0.625 ** 2])
  assert.ok(p[3 * stride] > 0.625)
  assert.ok(p[3 * stride + 1] > p[3 * stride] ** 2)
  for (const batch of [host, browser]) {
    batch.packet[1] = 4
    assert.equal(batch.run(), -1)
    batch.packet[1] = 1
    batch.packet[2 + stride + 4] = NaN
    assert.equal(batch.run(), 0)
    batch.packet[1] = 2
    assert.equal(batch.run(), -1)
  }
})

test('ballistic reference gives identical native and WASM positions through settling', () => {
  const host = fixedBatch('ballistic_v1', 23)
  const browser = fixedBatch('ballistic_v1', 23, wasm)
  for (const t of [0, 1, 1.5, 2, 2.5, 3, 1e6]) {
    // z starts 5 above contact. First flight lasts one second. With e=0.5
    // the first rebound lasts one second and the sequence ends at t=3.
    host.packet.set([t, 0, 0, 6, 2, 0, 0, 0, 0, -10, 1, 0, 0, 1, 1, 0.5, 2 * t, 0, 1])
    browser.packet.set(host.packet)
    assert.equal(host.run(), 0)
    assert.equal(browser.run(), 0)
    assert.deepEqual(browser.packet, host.packet)
    const height = t === 0 ? 5 : t === 1.5 ? 1.25 : 0
    assert.equal(host.packet[19], 2 * t)
    assert.ok(Math.abs(host.packet[22] - height) < 1e-12)
  }
})

test('slip reference and sustained slide correction match across native and WASM', () => {
  for (const module of [undefined, wasm]) {
    const check = fixedBatch('rolling_reference_v1', 45, module)
    const p = check.packet
    p.set([0.5, 0, 0, 2, 7, 0, 0, 0, 0, -10, 0, 0, 1, 2, 0.2, 1, 3.25, 0, 2])
    p[29] = 1
    p.set([6, 0, 0, 0, 1.25, 0], 30)
    assert.equal(check.run(), 0)
    assert.equal(p[22], 0)
    assert.deepEqual([...p.slice(42)], [0, 0, 1])
    const pose = fixedBatch('rolling_v3', 29, module)
    pose.packet.set([
      0.5, 1, 2, 0, 0, 1, 7, 0, -5, 0, 0, 0, 6, 0, 0, 0, 1.25, 0, 0, 0, -10, 3.5, 0, 2, 0, 0, 0, 1, 0.2,
    ])
    assert.equal(pose.run(), 1)
    assert.equal(pose.packet[21], 3.25)
    assert.ok(Math.abs(pose.packet[25] - Math.sin(0.15625)) < 1e-12)
    // Cylinder with 1.5 mm/s slip reaches rolling at 0.25 s.
    const c = Math.SQRT1_2
    pose.packet.set([
      0.5,
      1,
      -2,
      0,
      0,
      1,
      1.5,
      0,
      -5,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0.5,
      0,
      0,
      0,
      -10,
      0.75,
      0,
      2,
      -c,
      0,
      0,
      c,
      0.2,
    ])
    assert.equal(pose.run(), 1)
    assert.equal(pose.packet[21], 0.5625)
    assert.ok(Math.abs(pose.packet[25] - c * Math.sin(0.09375)) < 1e-12)
  }
})

test('two-sphere analytic impact agrees on desktop and WebAssembly at the contact tick', () => {
  for (const module of [undefined, wasm]) {
    const check = fixedBatch('pair_reference_v1', 45, module)
    const p = check.packet
    // Equal masses swap normal velocities. Both accelerate downwards.
    p.set([1, 0, 0, 0, 3, 0, 0, 0, 0, -10, 2, 1, 1, 1])
    p.set([6, 0, 0, -1, 0, 0], 23)
    p.set([3, 0, -5], 16)
    p.set([-1, 0, -10], 30)
    assert.equal(check.run(), 0)
    assert.equal(p[44], 1)
    assert.equal(p[22], 0)
    assert.equal(p[42], 0)
    p[0] = 2
    assert.equal(check.run(), 0)
    assert.deepEqual([...p.slice(19, 22)], [2, 0, -20])
    p[23] = 1
    assert.equal(check.run(), -1)
  }
})

test('loft tessellation matches across host and WASM with irregular stations', () => {
  const stations = [0, 1, 5]
  const count = 4 * 3 * (2 * 4 + 1)
  const start = 4 + 9 * stations.length
  const outputs = [undefined, wasm].map((module) => {
    const batch = fixedBatch('loft_v1', start + 9 * count + 6, module)
    batch.packet.set([3, 4, 4, 3])
    for (const [i, z] of stations.entries()) {
      const w = i === 1 ? 3 : 1
      batch.packet.set([z, -w, -1, w, -1, w, 1, -w, 1], 4 + i * 9)
    }
    assert.equal(batch.run(), count + 2)
    const result = Array.from(batch.packet.slice(start))
    assert.equal(result[4 * 12 * 3 + 2], 1)
    batch.packet[0] = 1e10
    assert.equal(batch.run(), -1)
    return result
  })
  assert.deepEqual(outputs[0], outputs[1])
})

test('solver-owned packets survive size changes and stay isolated across nested worlds', () => {
  for (const module of [undefined, wasm]) {
    const outer = variableBatch('joint_v1', module)
    const inner = variableBatch('joint_v1', module)
    const original = outer.resize(9)
    original.set([0, 0, 0, 0.01, 0, 1, 0, 9, 0])
    assert.equal(outer.run(), 0)
    for (const size of [9, 300000, 8, 18, 9]) {
      const view = inner.resize(size)
      assert.equal(view.length, size)
      assert.equal(inner.resize(size), view)
      view.fill(0)
      assert.equal(inner.run(), -1)
      assert.equal(outer.packet, original)
      assert.equal(outer.run(), 0)
    }
    for (const n of [0, -1, 1.5, NaN]) assert.throws(() => outer.resize(n), /dimensions/)
    assert.equal(outer.run(), 0)
  }
})

test('manifold frames share a basis and retain separate moments for each contact point', () => {
  const a = 4,
    b = a + 37,
    points = b + 37,
    output = points + 6
  const results = [undefined, wasm].map((module) => {
    const batch = variableBatch('contact_frame_v1', module)
    const p = batch.resize(output + 100)
    p.fill(0)
    p[3] = p[a + 26] = p[b + 26] = 1
    p[a + 22] = 0.5
    p.set([0.25, 0.25, 0.25], a + 4)
    p[a + 33] = -3
    p[a + 35] = 2
    p[b + 33] = 1
    p.set([2, 0, 0, -2, 0, 0], points)
    assert.equal(batch.run(), 0)
    // For the Z normal, the moments about Y are -2 and +2.
    // The floor moves upward at 1, changing both relative velocities.
    for (const sign of [1, -1]) {
      const at = output + (sign === 1 ? 0 : 50)
      assert.equal(p[at + 4], -2 * sign)
      assert.equal(p[at + 10], -0.5 * sign)
      assert.equal(p[at + 15], 1 / 1.5)
      assert.equal(p[at + 17], -1)
      assert.equal(p[at + 32], 1)
      assert.equal(p[at + 48], 1)
      assert.equal(p[at + 49], -4 - 4 * sign)
    }
    // A sphere always uses its radius along the normal for the lever arm.
    p[a + 30] = 2
    p[b + 30] = 1
    assert.equal(batch.run(), 0)
    assert.equal(p[output + 15], 2)
    assert.equal(p[output + 48], 1 / 1.5)
    assert.equal(p[output + 49], -4)
    assert.deepEqual(p.slice(output, output + 50), p.slice(output + 50))
    const result = p.slice(output)
    p[a + 22] = -1
    assert.equal(batch.run(), -1)
    p[a + 22] = 0.5
    p[3] = 0
    assert.equal(batch.run(), -1)
    assert.equal(batch.resize(3).length, 3)
    assert.equal(batch.run(), -1)
    return result
  })
  assert.deepEqual(results[0], results[1])
})

test('contact receipts survive scratch reuse and world storage growth', () => {
  const storage = contactStorage()
  for (const direction of [1, -1]) {
    storage.reset()
    const receipts: Array<() => Vector3> = []
    const a = sphere(1, -2 * direction),
      b = sphere(1, 0)
    const [first] = contactRows(
      a,
      b,
      [new Vector3()],
      new Vector3(direction, 0, 0),
      0,
      0,
      0,
      receipts,
      storage,
    )
    for (const count of [1, 4, 12, 1]) {
      const points = Array.from({ length: count }, () => new Vector3())
      contactRows(a, b, points, new Vector3(0, 1, 0), 0, 0, 0, undefined, storage)
    }
    assert.equal(first.normal.speed(), -2)
    first()
    assert.deepEqual(receipts[0]().toArray(), [direction, 0, 0])
    assert.equal(first.normal.speed(), 0)
  }
})

for (const module of [undefined, wasm]) {
  const host = module ? 'Wasm' : 'native'
  test(
    host + ' contact response separates individual rebounds from sustained loads across buffer growth',
    () => {
      // The left surface coefficient rises from 0 to 1 over 0..8 mm/s.
      const storage = contactStorage([2, 0, 0, 8, 1], module)
      const a = { ...sphere(1, 0), radius: 0 },
        b = sphere(Infinity, 0)
      a.position.z = 3
      b.position.z = -1
      a.velocity.z = -3
      a.spin.y = 1
      const left = {
        orientation: new Quaternion(),
        travel: new Vector3(0, 0, -0.25),
        acceleration: new Vector3(0, 0, -2),
      }
      const right = { orientation: new Quaternion(), travel: new Vector3(), acceleration: new Vector3() }
      const input = {
        left,
        right,
        lawA: -1,
        lawB: 0.5,
        h: 1,
        threshold: 2,
        overlap: 0.25,
        sustained: true,
        rolling: 0 as const,
      }
      function sample(count: number) {
        storage.reset()
        const points = Array.from({ length: count }, (_, i) => new Vector3(i % 2 ? -1 : 1, 0, 0))
        return storage.classify(a, b, points, new Vector3(0, 0, 1), 0, undefined, input)
      }
      for (const count of [2, 9, 2]) {
        const { rows, plane } = sample(count)
        assert.equal(plane, 4.25)
        assert.equal(rows.length, count)
        assert.deepEqual(
          rows.map((r) => [r.approach, r.target, r.sustained]),
          Array.from({ length: count }, (_, i) => (i % 2 ? [-2, 0, true] : [-4, 2, false])),
        )
      }
      input.threshold = 1
      const rebound = sample(2).rows[1]
      assert.equal(rebound.target, 0.75)
      assert.equal(rebound.sustained, false)
      input.threshold = 2
      right.travel.z = 2e-7
      assert.equal(sample(2).rows[1].sustained, false)
      right.travel.z = 0
      left.acceleration.z = -2 + 2e-8
      assert.equal(sample(2).rows[1].sustained, false)
      input.lawA = -2
      assert.throws(() => sample(1), /Invalid rigid contact response/)
    },
  )

  test(host + ' rolling needs a plane for a sphere or two points for a cylinder', () => {
    const storage = contactStorage([], module)
    const a = sphere(1, 0),
      b = sphere(Infinity, 0)
    const left = { orientation: new Quaternion(), travel: new Vector3(), acceleration: new Vector3() }
    const right = { ...left, orientation: new Quaternion() }
    function steady(rolling: 1 | 2, count = 1) {
      storage.reset()
      return storage.classify(
        a,
        b,
        Array.from({ length: count }, () => new Vector3()),
        new Vector3(0, 0, 1),
        1,
        undefined,
        { left, right, lawA: 0, lawB: 0, h: 1, threshold: 1, overlap: 0, sustained: false, rolling },
      ).steady
    }
    a.velocity.z = -1
    assert.equal(steady(1), true)
    right.orientation.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 4)
    assert.equal(steady(1), false)
    a.radius = 0
    assert.equal(steady(2), false)
    assert.equal(steady(2, 2), true)
    left.travel.z = -1e-7
    assert.equal(steady(2, 2), false)
  })
}

test('contact policy rejects incomplete results and invalid motion before reading a manifold', () => {
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('contact_frame_v2', module)
    const frame = 27,
      size = frame + 78 + 3 + 50 + 2
    const input = new Float64Array(size)
    input[1] = input[4] = input[frame + 3] = input[frame + 4 + 22] = 1
    input[frame + 4 + 26] = input[frame + 4 + 37 + 26] = 1
    batch.resize(size).set(input)
    assert.equal(batch.run(), 0)
    for (const n of [1, 26, 27, frame + 78, size - 1]) {
      batch.resize(n).set(input.subarray(0, n))
      assert.equal(batch.run(), -1)
    }
    for (const [slot, value] of [
      [0, -1],
      [0, size],
      [1, 0],
      [1, 2],
      [4, 0],
      [5, -1],
      [7, 2],
      [10, NaN],
      [20, 3],
      [20, 1],
      [frame, 1],
    ]) {
      const packet = batch.resize(size)
      packet.set(input)
      packet[slot] = value
      assert.equal(batch.run(), -1)
    }
  }
})

function independentStats() {
  return {
    velocityPasses: 0,
    velocityLimitHits: 0,
    normalBlocks: 0,
    frictionBlocks: 0,
    peakFactorEntries: 0,
    peakFrictionEntries: 0,
    frictionBudgetHits: 0,
  }
}

test('independent recovery separates interleaved normal and friction islands on both hosts', () => {
  function solve(module?: WebAssembly.Module) {
    const stats = independentStats()
    const resolve = independentContacts(false, stats, module)
    const bodies = Array.from({ length: 2 }, () => [sphere(1, 120), sphere(0.001, 0), sphere(1, 0)])
    const point = new Vector3(),
      x = new Vector3(1, 0, 0)
    const [[a, b, c], [d, e, f]] = bodies
    const rows = [
      constraint(b, a, point, x, 0, 1, 0),
      constraint(e, d, point, x, 0.5, 1, 0),
      constraint(c, b, point, x, 0, 1, 0),
      constraint(f, e, point, new Vector3(0.96, 0.28, 0), 0.5, 1, 0),
    ]
    resolve(rows, 0)
    assert.equal(stats.normalBlocks, 1)
    assert.equal(stats.frictionBlocks, 1)
    assert.equal(stats.velocityLimitHits, 0)
    assert.ok(stats.peakFactorEntries > 0 && stats.peakFrictionEntries > 0)
    const follower = 240 / 2.001
    for (const [i, body] of bodies[0].entries())
      assert.ok(Math.abs(body.velocity.x - (follower - (i ? 0 : 120))) < 1e-8)
    for (const row of rows) assert.ok(Math.abs(row.normal.speed() - row.target) < 1e-8)
    assert.ok(Math.abs(e.spin.z) > 1)
    return {
      stats,
      loads: rows.map((r) => [r.normal.total(), r.u.total(), r.v.total()]),
      motion: bodies.flat().map((b) => [...b.velocity.toArray(), ...b.spin.toArray()]),
    }
  }
  assert.deepEqual(solve(wasm), solve())
})

test('incompatible supports report exhaustion once and leave other islands settled', () => {
  for (const module of [undefined, wasm]) {
    const stats = independentStats()
    const solve = independentContacts(true, stats, module)
    const wall = sphere(Infinity, 1),
      other = sphere(Infinity, -1)
    const free = sphere(1, 0),
      trapped = sphere(1, 0)
    const point = new Vector3(),
      x = new Vector3(1, 0, 0)
    const rows = [
      constraint(trapped, wall, point, x, 0, 0, 0),
      constraint(free, wall, point, x, 0, 0, 0),
      constraint(other, trapped, point, x, 0, 0, 0),
    ]
    solve(rows, 2, true)
    assert.equal(stats.velocityLimitHits, 1)
    assert.equal(stats.velocityPasses, 256 + 512)
    assert.equal(free.velocity.x, 1)
    assert.equal(wall.velocity.x, 1)
    assert.equal(other.velocity.x, -1)
    assert.equal(rows[1].normal.total(), 1)
    solve([rows[1]], 0)
    assert.equal(stats.velocityLimitHits, 1)
    assert.equal(stats.velocityPasses, 256 + 512 + 1)
  }
})

test('independent contact solver validates mode flags, endpoint IDs and complete diagnostics', () => {
  for (const module of [undefined, wasm]) {
    const batch = variableBatch('relax_v2', module)
    const packet = new Float64Array(5 + 70 + 12 + 7)
    packet.set([1, 2, 0, 0, 0, 1, 2, 1, 0, 1])
    packet[5 + 19] = 1
    packet[5 + 70] = -3
    batch.resize(packet.length).set(packet)
    assert.equal(batch.run(), 0)
    assert.equal(batch.packet[5 + 66], 3)
    assert.deepEqual([...batch.packet.slice(-7)], [2, 0, 0, 0, 0, 0, 0])
    for (const [slot, value] of [
      [0, 0],
      [1, 1],
      [2, -1],
      [3, 2],
      [4, 0.5],
      [5, 2],
      [6, 0],
      [75, NaN],
    ]) {
      batch.packet.set(packet)
      batch.packet[slot] = value
      assert.equal(batch.run(), -1)
    }
    for (const size of [1, 7, 11, packet.length - 1]) {
      batch.resize(size).set(packet.subarray(0, size))
      assert.equal(batch.run(), -1)
    }
  }
})
