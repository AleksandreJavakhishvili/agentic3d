// node --import tsx benchmarks/ground/check.mjs after building rigid and the release CLI
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { evaluate, groundAssembly } from '../../src/sdk.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { run } from '../native-cli.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const scene = read(new URL('../../examples/stereo.json', import.meta.url))
const delivery = read(new URL('../../examples/stereo-delivery.json', import.meta.url))
const { minMargin, ...options } = delivery.ground
const frame = evaluate(scene)
const { report } = groundAssembly(frame, options)
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
assert.deepEqual(groundAssembly(frame, options, wasm).report, report)
assert.equal(report.deltaZ, -4)
assert.ok(report.footprint.marginMm >= minMargin)

const home = mkdtempSync(join(tmpdir(), 'stereo-'))
try {
  run(home, 'replace', { base: 1, label: 'Stereo', scene, select: [] })
  const { manifest } = run(home, 'render', { ...delivery, width: 96, height: 64, samples: 2 })
  const { ground } = read(manifest)
  for (const key of ['deltaZ', 'verifiedContacts', 'footprint']) {
    assert.deepEqual(ground[key], report[key])
  }
  const saved = read(join(dirname(manifest), 'scene.json'))
  assert.deepEqual(saved.prefabs, scene.prefabs)
  assert.equal(groundAssembly(evaluate(saved), options).report.deltaZ, 0)
  const glb = await loadGlb(join(dirname(manifest), 'model.glb'))
  for (const id of ['left_trim', 'left_ring', 'left_paper', 'left_center']) {
    const mesh = frame.model.meshes[frame.model.objects[id].mesh]
    const { geometry } = glb.scene.getObjectByName(id)
    assert.deepEqual([...geometry.index.array], [...mesh.indices])
    for (const name of ['normal', 'position']) {
      const expected = mesh[name + 's']
      const actual = geometry.attributes[name].array
      assert.equal(actual.length, expected.length)
      assert.ok(actual.every((x, i) => Math.abs(x - expected[i]) < 1e-6), id + ' ' + name)
    }
  }
  console.log(ground.footprint)
} finally {
  rmSync(home, { recursive: true, force: true })
}
