// From studio: node --import tsx tools/native-meter-parity.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../benchmarks/native-cli.mjs'

const options = { width: 128, height: 96, backend: 'cpu', samples: 16, sampleSeed: 0 }

function compareMetrics(label, actual, expected) {
  for (const [key, value] of Object.entries(expected)) {
    const path = `${label}.${key}`
    if (['pixels', 'width', 'height'].includes(key)) {
      assert.equal(actual[key], value, path)
      continue
    }
    // Allow small CPU shading differences, keeping mask size and EV exact.
    const tolerance = ['meanLuma', 'contrast'].includes(key) ? 0.5 : 0.002
    assert.ok(
      Number.isFinite(actual[key]) && Math.abs(actual[key] - value) <= tolerance,
      `${path}: native ${actual[key]}, TS ${value} (tolerance ${tolerance})`,
    )
  }
}

const home = mkdtempSync(join(tmpdir(), 'agentic3d-meter-'))
process.env.AGENTIC3D_HOME = home
try {
  const { Store } = await import('../src/store.ts')
  const { compose } = await import('../src/compose.ts')
  const { evaluate } = await import('../src/scene.ts')
  const { traceMetered } = await import('../src/metering.ts')

  const { add, mat, light, scene } = compose('Meter stage')
  const wall = add('box', mat('wall', '#444444'), [0, 1, 0], [6, 0.2, 5])
  const subject = add('box', mat('clay', '#cccccc'), [0, -1, 0], [2, 0.2, 2])
  light([-2, -5, 2], 3, 12)
  const db = new Store()
  try {
    const stage = db.commit(db.head(), 'Stage', scene([0, -6, 0], [0, 0, 0], 4))
    const ring = db.commit(
      stage.revision,
      'Ring',
      JSON.parse(readFileSync(new URL('../examples/allegra.json', import.meta.url), 'utf8')),
    )

    async function check(label, { revision, scene }, autoExposure, backdrop = null) {
      const settings = autoExposure === true ? {} : autoExposure
      const expected = await traceMetered(evaluate(scene), options, settings)
      assert.equal(expected.excludedBackdrop, backdrop, label)
      const receipt = run(home, 'render', { revision, ...options, autoExposure })
      const meter = receipt.metering
      assert.ok(meter, `${label}: missing metering receipt`)
      assert.equal(meter.excludedBackdrop, expected.excludedBackdrop, label)
      assert.equal(meter.exposure, expected.exposure, `${label} exposure`)
      compareMetrics(label + '.metrics', receipt.metrics, expected.imageMetrics)
      compareMetrics(label + '.metering.metrics', meter.metrics, expected.metrics)
      compareMetrics(label + '.metering.baseline', meter.baseline, expected.baseline)
      console.log(label, meter.metrics.pixels, 'pixels, EV', meter.exposure)
      return meter.metrics.pixels
    }

    assert.equal(await check('default', stage, true), options.width * options.height)
    assert.equal(await check('auto backdrop', stage, { objects: 'auto' }, wall), 48 * 48)
    const cropped = await check('cropped subject', stage, {
      objects: [subject],
      region: { x: 0.125, y: 0.25, width: 0.375, height: 0.375 },
    })
    assert.equal(cropped, 24 * 36)
    await check('ring', ring, true)
    await check('bright ring', ring, {
      targetLuma: 235,
      minContrast: 10,
      maxClipping: 0.1,
    })
  } finally {
    db.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
