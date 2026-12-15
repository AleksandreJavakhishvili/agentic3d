import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { lattice, latticePanel, type LatticeSpec } from '../src/physics/lattice.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { hood } from '../examples/hood.js'
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const pair: LatticeSpec = {
  nodes: [
    { position: [0, 0, 0], massKg: 1 },
    { position: [2, 0, 0], massKg: 3 },
  ],
  links: [{ a: 0, b: 1, stiffness: 100, restM: 1 }],
}
test('mass-weighted XPBD projection preserves momentum even at predicted collapse', () => {
  for (const module of [undefined, wasm]) {
    const model = lattice(pair, module)
    model.step(0.1)
    const [a, b] = model.snapshot().nodes
    assert.ok(Math.abs(a.velocity[0] + 3 * b.velocity[0]) < 1e-12)
    assert.ok(Math.abs(a.position[0] - 3 / 7) < 1e-12)
    const collapsed = lattice(
      {
        ...pair,
        nodes: [
          { position: [0, 0, 0], massKg: 0 },
          { position: [1, 0, 0], massKg: 1, velocity: [-10, 0, 0] },
        ],
      },
      module,
    )
    collapsed.step(0.1)
    assert.ok(Math.abs(collapsed.snapshot().nodes[1].position[0] - 0.5) < 1e-12)
  }
})
test('plastic rest length is permanent, fracture is irreversible, and compression does not tear', () => {
  for (const module of [undefined, wasm]) {
    const model = lattice(
      {
        nodes: pair.nodes.map((n) => ({ ...n, massKg: 0 })),
        links: [{ ...pair.links[0], yieldStrain: 0.1, flowPerSecond: Math.LN2, breakStrain: 0.5 }],
      },
      module,
    )
    model.pin(1, [1.32, 0, 0])
    model.step(1)
    assert.ok(Math.abs(model.snapshot().links[0].restM - 1.1) < 1e-12)
    model.pin(1, [1.1, 0, 0])
    model.step(1)
    assert.ok(Math.abs(model.snapshot().links[0].strain) < 1e-12)
    model.pin(1, [0.2, 0, 0])
    assert.equal(model.step(0.01), 0)
    model.pin(1, [2, 0, 0])
    assert.equal(model.step(0.01), 1)
    model.pin(1, [1, 0, 0])
    assert.equal(model.step(0.01), 1)
  }
})
test('rectangular panel topology, validation and isolated state', () => {
  const patch = latticePanel(4, 3, (x, y, rim) => ({ position: [x, y, 0], massKg: rim ? 0 : 1 }), {
    axial: { stiffness: 1000 },
    diagonal: { stiffness: 500 },
  })
  assert.equal(patch.triangles.length, 36)
  assert.equal(patch.links.length, 29)
  const model = lattice({ ...patch, gravity: [0, 0, -10] })
  assert.throws(() => model.pin(5, [0, 0, 0]))
  assert.throws(() => model.step(0))
  assert.throws(() => lattice({ ...pair, links: [{ ...pair.links[0], b: 4 }] }))
  assert.throws(() => latticePanel(0, 1, () => pair.nodes[0], { axial: { stiffness: 1 } }))
  model.step(0.01)
  const first = model.snapshot()
  assert.ok(first.nodes[5].position[2] < 0)
  first.nodes[5].position[2] = 10
  assert.ok(model.snapshot().nodes[5].position[2] < 0)
})
test('stamped panel motion and link failures match across native Rust and WebAssembly', () => {
  function run(module?: WebAssembly.Module) {
    const model = lattice({ ...hood, iterations: 10, dampingPerSecond: 23 }, module)
    for (const [
      i,
      {
        position: [x, y, z],
        massKg,
      },
    ] of hood.nodes.entries()) {
      if (!massKg && y > 2) model.pin(i, [x, y - 0.6, z + 0.08])
    }
    for (let i = 0; i < 60; i++) model.step(1 / 120)
    return model.snapshot()
  }
  const native = run()
  assert.ok(native.links.some((l) => l.broken))
  assert.ok(native.nodes.every((n) => n.position.every(Number.isFinite)))
  assert.deepEqual(native, run(wasm))
})
