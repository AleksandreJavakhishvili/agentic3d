// The blue and gold deliveries have identical geometry. Compare both to
// a temporary control that moves the deck clear of the body.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../native-cli.mjs'
const home = mkdtempSync(join(tmpdir(), 'camera-contact-'))
try {
  let base = 1
  for (const stage of ['first', 'revised']) {
    const scene = JSON.parse(readFileSync(new URL('agentic3d-2/' + stage + '.json', import.meta.url)))
    const saved = run(home, 'replace', { scene, base, label: stage, select: [] })
    base = saved.revision
    const pair = { first: 'Chassis', second: 'UpperDeck' }
    const report = run(home, 'surface_contact', pair)
    assert.equal(report.relation, 'crossing')
    assert.equal(report.triangles.length, 2)
    const control = run(home, 'surface_contact', {
      ...pair,
      changes: { parts: { UpperDeck: { position: [0, 0, 95] } } },
    })
    assert.equal(control.relation, 'separate')
    assert.deepEqual(run(home, 'surface_contact', pair), report)
    console.log(stage, report)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
