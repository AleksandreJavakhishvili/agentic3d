import { mkdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { example } from './guided-helpers.mjs'
import { run } from '../native-cli.mjs'
import assert from 'node:assert/strict'

mkdirSync(process.argv[2], { recursive: true })
const home = mkdtempSync(join(tmpdir(), 'detail-'))
try {
  const scene = example('openwork')
  scene.materials.gold.color = '#e99478'
  for (const [i, options] of [
    { samples: 8 },
    { samples: 8, sampler: 'split', denoise: 'guided' },
    { samples: 64, sampler: 'split', denoise: 'guided' },
  ].entries()) {
    const deliver = { width: 640, height: 480, ...options }
    const base = 1 + 2 * i
    run(home, 'replace', { base, label: 'Rose', scene, deliver })
    run(home, 'edit', {
      base: base + 1,
      label: 'Platinum rim',
      changes: {
        parts: {
          star0Seat: {
            asset: { copyAs: 'soloSeat', bevel: 0.18 },
            material: { copyAs: 'platinum', color: '#e7efff', roughness: 0.09 },
          },
        },
      },
      deliver,
    })
    const result = run(home, 'renders', { compareTo: base + 1 })
    assert.ok(result.changedPixels > 0)
    copyFileSync(result.png, join(process.argv[2], 'detail-' + i + '.png'))
    console.log(i, result.changedPixels, result.crop)
    if (i === 0) {
      const detail = run(home, 'renders', { compareTo: base + 1, detailSamples: 16 })
      assert.deepEqual(detail.crop, result.crop)
      assert.equal(detail.changedPixels, result.changedPixels)
      copyFileSync(detail.png, join(process.argv[2], 'detail-3.png'))
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
