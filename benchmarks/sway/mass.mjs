import { readFileSync } from 'node:fs'
import { auditGlbSupport } from '../../src/sdk.js'
import { upperBody, fullBody, supportCheck } from './loads.mjs'
for (const rig of ['balanced', 'tall', 'dense', 'dense-tall']) {
  const bytes = readFileSync(new URL(rig + '.glb', import.meta.url))
  for (const loads of [upperBody, fullBody])
    for (const hz of [48, 60, 96, 120, 144, 180, 200, 239, 240, 241, 270, 299]) {
      const report = await auditGlbSupport(bytes, supportCheck(loads, hz))
      if (rig.startsWith('dense') && !report.passed) throw Error('Support regression ' + rig + ' ' + hz)
      console.log(
        rig,
        report.totalKg,
        hz,
        report.failures,
        report.sampleCount,
        Math.min(...report.timeline.map((t) => t.marginMm)),
        [...new Set(report.timeline.flatMap((t) => t.failures))],
      )
    }
}
