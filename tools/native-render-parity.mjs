// Keep both gallery implementations on one disposable workspace.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
const home = mkdtempSync(join(tmpdir(), 'agentic3d-render-'))
process.env.AGENTIC3D_HOME = home
try {
  const { execute } = await import('../src/commands.ts')
  const { Store } = await import('../src/store.ts')
  const { pixelDifference } = await import('../src/metrics.ts')
  const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
  const cli = (tool, args = {}) =>
    JSON.parse(execFileSync(bin, [tool, '-'], { input: JSON.stringify(args) }))
  const base = cli('inspect')
  const db = new Store()
  try {
    const wedges = JSON.parse(readFileSync('examples/mesh.json', 'utf8'))
    db.commit(base.revision, 'Shared mesh', wedges)
    db.commit(2, 'Band', JSON.parse(readFileSync('examples/allegra.json', 'utf8')))
    db.commit(3, 'Copper vane', JSON.parse(readFileSync('examples/animation.json', 'utf8')))
    for (const trial of [
      { revision: 4, time: 1.25, samples: 8 },
      { revision: 4, time: 5.25, freeze: true, samples: 8 },
      {
        revision: 3,
        samples: 16,
        changes: {
          parameters: { innerDiameter: 18 },
          materials: { stone: { color: '#c5e5ff', dispersion: 0.044 } },
        },
      },
      { revision: 1, samples: 8 },
      {
        revision: 2,
        samples: 16,
        changes: {
          materials: { clay: { grain: { scale: 0.35, pigment: 0.3, roughness: 0.45, bump: 0.25 } } },
        },
      },
      {
        revision: 1,
        samples: 64,
        sampleSeed: 13,
        adaptive: true,
        sampler: 'progressive',
        denoise: true,
        toneMapping: 'filmic',
        changes: {
          camera: { aperture: 2, focusDistance: 40 },
          environment: { strength: 0.5, yaw: 20 },
          lights: { key: { height: 4, roll: 34 } },
          materials: { opal: { kind: 'glass', ior: 2.417, dispersion: 0.04 } },
        },
      },
      {
        revision: 2,
        samples: 16,
        changes: { parts: { back: { parent: 'front', rotation: [10, 25, 150] } } },
      },
    ]) {
      const args = { width: 96, height: 72, backend: 'cpu', ...trial }
      const a = cli('render', args)
      const b = await execute(db, 'render', args)
      const decode = (shot) => PNG.sync.read(readFileSync(shot.png))
      const diff = pixelDifference(decode(a), decode(b))
      console.log('revision', a.revision, 'samples', a.samples, 'RMSE', diff.rmse, 'PSNR', diff.psnrDb)
      assert(diff.rmse < 3, JSON.stringify(diff))
      assert(Math.abs(a.metrics.meanLuma - b.metrics.meanLuma) < 1)
      const opts = { revision: a.revision, includeScene: true }
      const gallery = cli('renders', opts)
      const full = await execute(db, 'renders', opts)
      for (const shot of [a, b]) {
        const rust = gallery.find((s) => s.id === shot.renderId)
        const node = full.find((s) => s.id === shot.renderId)
        assert.deepEqual(rust.scene, node.scene)
        assert.deepEqual(rust.metrics, node.metrics)
      }
      assert.deepEqual(
        gallery.find((s) => s.id === a.renderId).scene,
        gallery.find((s) => s.id === b.renderId).scene,
      )
    }
    assert.equal(db.head(), 4)
  } finally {
    db.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
