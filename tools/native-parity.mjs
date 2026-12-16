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
  const cli = (name, args = {}) =>
    JSON.parse(
      execFileSync(bin, [name, JSON.stringify(args)], { env: { ...process.env, AGENTIC3D_HOME: home } }),
    )
  const { Store } = await import('../src/store.ts')
  const { execute } = await import('../src/commands.ts')
  const db = new Store(join(home, 'studio.sqlite'))
  try {
    // Start with the full host's procedural ring and preserve it across a native replacement.
    const initial = await execute(db, 'inspect', {})
    assert.equal(initial.scene.generator, 'eternity-band')
    assert(cli('inspect', { select: [] }).unsupported)
    const saved = cli('replace', { base: 1, label: 'Lamp', scene })
    assert.deepEqual(saved, db.get())
    const select = ['/parts', '/parts/foot/rotation/1', '/parts/missing']
    assert.deepEqual(cli('inspect', { select }), await execute(db, 'inspect', { select }))
    const edited = db.edit(2, 'Full host', {
      camera: { span: 30 },
      materials: { shell: { roughness: 0.3 } },
    })
    assert.deepEqual(cli('inspect').scene, edited.scene)
    const changes = {
      parts: { shade: null, stem: { position: [3, 0, 0] } },
      lights: { key: { power: 800 } },
    }
    const updated = cli('edit', { base: 3, label: 'Native', changes })
    assert.deepEqual(updated.scene, (await execute(db, 'inspect', {})).scene)
    assert.deepEqual(cli('history'), JSON.parse(JSON.stringify(db.history())))
    const receipt = cli('export_glb', { revision: 2 })
    assert.deepEqual(readFileSync(receipt.asset), readFileSync(native.asset))
    assert.deepEqual(db.get(1).scene, initial.scene)
  } finally {
    db.close()
  }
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
