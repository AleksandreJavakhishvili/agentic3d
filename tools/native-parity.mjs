import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { NodeIO } from '@gltf-transform/core'
import { glb, evaluate } from '../src/sdk.ts'
import validator from 'gltf-validator'
import { Box3, Vector3, Matrix4 } from 'three'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const home = mkdtempSync(join(tmpdir(), 'native-parity-'))
try {
  const scene = JSON.parse(readFileSync('examples/assembly.json', 'utf8'))
  scene.parts.foot.rotation = [12, 34, 56]
  scene.parts.shade.parent = 'foot'
  scene.parts.shade.rotation = [28, 79, 11]
  const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
  const native = JSON.parse(
    execFileSync(bin, ['compile_glb'], {
      input: JSON.stringify(scene),
      env: { ...process.env, AGENTIC3D_HOME: home },
    }),
  )
  const expected = new Map()
  let reference = true
  for (const bytes of [readFileSync(native.asset), await glb(evaluate(scene), { shot: false })]) {
    const report = await validator.validateBytes(bytes)
    assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues))
    const doc = await new NodeIO().readBinary(bytes)
    doc
      .getRoot()
      .listScenes()[0]
      .traverse((n) => {
        if (!n.getMesh()) return
        const p = n.getMesh().listPrimitives()[0],
          a = p.getAttribute('POSITION'),
          m = new Matrix4().fromArray(n.getWorldMatrix()),
          bounds = new Box3()
        for (let i = 0; i < a.getCount(); i++)
          bounds.expandByPoint(new Vector3().fromArray(a.getElement(i, [])).applyMatrix4(m))
        const actual = {
          count: p.getIndices().getCount(),
          bounds: [...bounds.min, ...bounds.max],
          material: p.getMaterial().getName(),
        }
        if (reference) expected.set(n.getName(), actual)
        else {
          const first = expected.get(n.getName())
          assert(first, n.getName())
          assert.equal(first.count, actual.count)
          assert.equal(first.material, actual.material)
          actual.bounds.forEach((v, i) => assert(Math.abs(v - first.bounds[i]) < 1e-8, n.getName()))
          expected.delete(n.getName())
        }
      })
    if (reference) assert.equal(expected.size, Object.keys(scene.parts).length)
    reference = false
  }
  assert.equal(expected.size, 0)
} finally {
  rmSync(home, { recursive: true, force: true })
}
