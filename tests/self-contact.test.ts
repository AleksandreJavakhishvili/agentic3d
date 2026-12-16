import './isolated.js'
import { Vector3, Euler } from 'three'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openStudio, selfContactSampler } from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import mesh from '../examples/mesh.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const a = [0, 0, 0, 2, 0, 0, 0, 2, 0]
const crossing = [0.5, 0.5, -1, 0.5, 0.5, 1, 2, 2, 0]
const indices = [0, 1, 2, 3, 4, 5]
const clear = { pairs: 0, faces: null, collapsed: 0 }
const hit = { pairs: 1, faces: [0, 1], collapsed: 0 }
for (const module of [undefined, wasm]) {
  const name = module ? 'WASM' : 'native'
  test(name + ' detects crossings, contact, coplanar containment and a separating in-plane axis', () => {
    const check = selfContactSampler({ positions: [...a, ...crossing], indices }, module)
    assert.deepEqual(check(), hit)
    assert.deepEqual(check([...a, 1, 2, 0, 2, 1, 0, 2, 2, 0]), clear)
    assert.deepEqual(check([...a, 0.1, 0.1, 0, 0.5, 0.1, 0, 0.1, 0.5, 0]), hit)
    assert.deepEqual(check([...a, 1, 1, 0, 2, 2, 0, 3, 1, 0]), hit)
    assert.deepEqual(check([...a, 0, 0, 1e-12, 2, 0, 1e-12, 0, 2, 1e-12]), clear)
    assert.deepEqual(check([...a, ...Array(9).fill(0)]), { ...clear, collapsed: 1 })
    assert.throws(() => check(a), /vertex count/)
    assert.throws(() => check([...a, ...crossing.slice(0, -1), NaN]), /Invalid/)
    assert.deepEqual(check(), hit)
    assert.throws(() => selfContactSampler({ positions: a, indices }, module)(), /Invalid/)
  })
  test(name + ' retains coplanar overlap under oblique rotations', () => {
    const positions = [...a, 0.1, 0.1, 0, 0.5, 0.1, 0, 0.1, 0.5, 0]
    const check = selfContactSampler({ positions, indices }, module)
    for (let i = 1; i <= 100; i++) {
      const points: number[] = []
      for (let k = 0; k < 18; k += 3)
        points.push(
          ...new Vector3()
            .fromArray(positions, k)
            .applyEuler(new Euler(i, 0.5 * i, 0.2))
            .toArray(),
        )
      assert.deepEqual(check(points), hit)
    }
  })
  test(name + ' ignores shared indices and counts each pair once across tree splits', () => {
    assert.deepEqual(
      selfContactSampler({ positions: [...a, 2, 2, 0], indices: [0, 1, 2, 1, 3, 2] }, module)(),
      clear,
    )
    const positions = Array.from({ length: 41 }, (_, i) =>
      a.map((v, k) => (k % 3 === 0 ? v + 10 * (i % 7) : v)),
    ).flat()
    const result = selfContactSampler(
      { positions, indices: Array.from({ length: positions.length / 3 }, (_, i) => i) },
      module,
    )()
    assert.deepEqual(result, { pairs: 6 * 15 + 10, faces: [0, 7], collapsed: 0 })
  })
}

test('a pose with positive local volume can still bring separated surface patches into contact', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = {
    ...mesh,
    assets: {
      panels: { positions: [-5, -2, 0, -3, 0, 0, -5, 2, 0, 5, -2, 0, 5, 2, 0, 3, 0, 0], indices },
    },
    parts: { front: { ...mesh.parts.front, asset: 'panels', dimensions: [10, 4, 1] } },
    rigs: {
      front: {
        root: [-5, 0, 0],
        joint: [0, 0, 0],
        tip: [5, 0, 0],
        target: [5, 0, 0],
        pole: [0, 5, 0],
        blend: 1,
      },
    },
    animation: {
      duration: 2,
      tracks: [
        {
          target: 'rigs.front.target',
          keys: [
            { time: 0, value: [5, 0, 0] },
            { time: 1, value: [-4, 0, 0] },
            { time: 2, value: [5, 0, 0] },
          ],
        },
      ],
    },
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Panels',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const args = { revision, name: 'front', times: [2, 1, 0] }
  const plain = await studio.call('audit_skin', args)
  assert.equal(plain.results[0].minimum, 1)
  assert.equal(plain.results[0].selfContact, undefined)
  const result = await studio.call('audit_skin', { ...args, selfContact: true })
  assert.deepEqual(result.results[0].selfContact, {
    failedSamples: 1,
    firstFailure: { time: 1, ...hit },
  })
  assert.equal(result.changes, null)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
