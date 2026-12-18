import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { KHRMaterialsIOR, KHRMaterialsTransmission } from '@gltf-transform/extensions'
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
  const profile = process.argv.includes('--debug') ? 'debug' : 'release'
  const bin = `native-agent/target/${profile}/agentic3d` + (process.platform === 'win32' ? '.exe' : '')
  const compile = (scene) =>
    JSON.parse(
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
    const generators = cli('generators')
    // Wrap is a native authoring shortcut. Its saved extrusion is portable.
    assert.match(generators.assembly.description, /shape:wrap/)
    delete generators.assembly.description
    assert.deepEqual(generators, await execute(db, 'generators', {}))
    const initial = await execute(db, 'inspect', {})
    assert.equal(initial.scene.generator, 'eternity-band')
    assert.deepEqual(cli('inspect', { select: [] }), await execute(db, 'inspect', { select: [] }))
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
    assert.deepEqual(readFileSync(receipt.asset), readFileSync(compile(scene).asset))
    assert.deepEqual(db.get(1).scene, initial.scene)
    const wedges = JSON.parse(readFileSync('examples/mesh.json', 'utf8'))
    cli('replace', { label: 'Twin wedges', base: 4, scene: wedges, select: [] })
    const testMesh = {
      positions: [0, 0, 0, 4, 0, 0, 4, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 0, 3, 2],
      normals: Array(4).fill([1, 2, 3]).flat(),
      reference: { min: [0, 0, 0], extent: [8, 2, 1] },
    }
    const preview = { changes: { assets: { open: testMesh } } }
    for (const options of [
      {},
      preview,
      { ...preview, asset: 'open' },
      { ...preview, offset: 1, limit: 1 },
      { changes: { assets: { open: { ...testMesh, indices: [0, 1, 2, 0, 3, 2, 2, 1, 0] } } } },
    ]) {
      assert.deepEqual(cli('audit_meshes', options), await execute(db, 'audit_meshes', options))
    }
    assert.equal(db.head(), 5)
    const changesMesh = { assets: { wedge: { ...testMesh, indices: [0, 1, 2, 0, 2, 3] } } }
    cli('edit', { base: 5, label: 'Replace geometry', changes: changesMesh, select: [] })
    for (const revision of [5, 6]) {
      const { scene } = db.get(revision)
      const receipt = cli('export_glb', { revision })
      assert.equal(receipt.instances, 2)
      assert.equal(receipt.meshes, 1)
      const raw = readFileSync(receipt.asset)
      const report = await validator.validateBytes(raw)
      assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues))
      const arrays = async (bytes) => {
        const doc = await new NodeIO()
          .registerExtensions([KHRMaterialsIOR, KHRMaterialsTransmission])
          .readBinary(bytes)
        return Object.fromEntries(
          doc
            .getRoot()
            .listNodes()
            .filter((n) => n.getMesh())
            .map((n) => {
              const p = n.getMesh().listPrimitives()[0]
              return [
                n.getName(),
                [
                  p.getIndices().getArray(),
                  p.getAttribute('POSITION').getArray(),
                  p.getAttribute('NORMAL')?.getArray(),
                ],
              ]
            }),
        )
      }
      assert.deepEqual(await arrays(raw), await arrays(await glb(evaluate(scene), { shot: false })))
    }
    const { importOBJ } = await import('../src/assets.ts')
    const vertices = 'v 1 2 3\nv 5 2 3\nv 5 4 3\nv 1 4 3\n'
    for (const tail of [
      'mtllib missing.mtl\r\nf -4 -3 -2 -1 # quad',
      'vt .5 1e-1\nvn 0 0 2\nvn 0 0 -1\nf 1/1/1 2/1/1 3/1/1\nf 3//-1 2//-1 1//-1',
    ]) {
      const text = vertices + tail
      const receipt = cli('import_obj', { base: db.head(), label: 'Import', name: 'wedge', text })
      const imported = importOBJ(text)
      assert.equal(receipt.triangles, imported.indices.length / 3)
      assert.deepEqual(db.get().scene.assets.wedge, imported)
      assert.deepEqual(cli('audit_meshes'), await execute(db, 'audit_meshes', {}))
    }
    // Alternate writers in a single history. A normalized full-host scene
    // must still accept the same recording in the standalone player.
    const cargo = JSON.parse(readFileSync('examples/cargo-push.json', 'utf8'))
    const { inputs } = JSON.parse(readFileSync('examples/replays/cargo-push.json', 'utf8'))
    const { revision } = cli('replace', { base: db.head(), scene: cargo, label: 'Cargo', select: [] })
    const win = cli('replay_game', { revision, inputs })
    assert.equal(win.status, 'won')
    const harder = db.edit(revision, 'Two points', { game: { ...cargo.game, goal: 2 } })
    const after = cli('replay_game', { revision: harder.revision, inputs })
    assert.equal(after.status, 'playing')
    assert.equal(after.score, 1)
    const reverted = cli('edit', {
      base: harder.revision,
      label: 'One point',
      changes: { game: cargo.game },
      select: [],
    })
    assert.deepEqual(cli('replay_game', { revision: reverted.revision, inputs }), {
      ...win,
      revision: reverted.revision,
    })
    assert.equal(db.get().scene.game.goal, 1)
    assert.equal(db.get(harder.revision).scene.game.goal, 2)
  } finally {
    db.close()
  }
  const band = JSON.parse(readFileSync('examples/allegra.json', 'utf8'))
  const torus = { ...band, generator: 'torus', materials: { surface: band.materials.metal } }
  const cuts = { ...band, generator: 'assembly', shapes: {}, parts: {} }
  for (const [i, cut] of ['round', 'oval', 'pear', 'cushion', 'princess', 'emerald'].entries()) {
    cuts.shapes[cut] = { kind: 'diamond', cut }
    cuts.parts[cut] = {
      shape: 'procedural',
      asset: cut,
      position: [i * 4, 0, 0],
      dimensions: [2, 3, 2],
      material: 'stone',
    }
  }
  const flange = JSON.parse(readFileSync('examples/flange.json', 'utf8'))
  const grid = structuredClone(flange)
  grid.shapes.part1 = {
    kind: 'plate',
    size: [60, 60, 5],
    bores: [{ diameter: 4, pattern: { columns: 4, rows: 3, pitch: [9, 8] } }],
  }
  const orchard = JSON.parse(readFileSync('examples/orchard.json', 'utf8'))
  const rounded = {
    ...cuts,
    shapes: { tile: { kind: 'roundedBox' } },
    parts: { base: { ...orchard.parts.base, material: 'stone' } },
  }
  const terrain = JSON.parse(readFileSync('examples/terrain.json', 'utf8'))
  const slope = structuredClone(terrain)
  slope.shapes.basin.diagonal = 'falling'
  delete slope.shapes.basin.creaseAngle
  for (const fixture of [scene, band, torus, cuts, flange, grid, rounded, orchard, terrain, slope]) {
    const native = compile(fixture)
    const frame = evaluate(fixture)
    const expected = new Map()
    let reference = true
    for (const bytes of [readFileSync(native.asset), await glb(frame, { shot: false })]) {
      const report = await validator.validateBytes(bytes)
      assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues))
      const doc = await new NodeIO()
        .registerExtensions([KHRMaterialsIOR, KHRMaterialsTransmission])
        .readBinary(bytes)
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
          const part = fixture.parts?.[n.getName()]
          if (['roundedBox', 'heightfield'].includes(fixture.shapes?.[part?.asset]?.kind)) {
            actual.geometry = [
              p.getIndices().getArray(),
              a.getArray(),
              p.getAttribute('NORMAL').getArray(),
            ]
          }
          if (reference) expected.set(n.getName(), actual)
          else {
            const first = expected.get(n.getName())
            assert(first, n.getName())
            assert.deepEqual(first.geometry, actual.geometry)
            assert.equal(first.count, actual.count)
            assert.equal(first.material, actual.material)
            actual.bounds.forEach((v, i) => assert(Math.abs(v - first.bounds[i]) < 1e-8, n.getName()))
            expected.delete(n.getName())
          }
        })
      if (reference) {
        assert.equal(expected.size, Object.keys(frame.model.objects).length)
        if (fixture === terrain || fixture === slope) assert(expected.get('terrain')?.geometry)
        if (fixture === rounded || fixture === orchard) assert(expected.get('base')?.geometry)
      }
      reference = false
    }
    assert.equal(expected.size, 0)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
