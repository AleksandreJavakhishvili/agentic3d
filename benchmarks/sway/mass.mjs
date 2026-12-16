import { readFileSync } from 'node:fs'
import { auditGlbSupport } from '../../src/sdk.js'
import { upperBody, fullBody, supportCheck, rates, rotatingLoads, bindLegs } from './loads.mjs'
for (const rig of ['balanced', 'tall', 'dense', 'dense-tall', 'optimized', 'optimized-tall']) {
  const bytes = readFileSync(new URL(rig + '.glb', import.meta.url))
  const models = [upperBody, fullBody]
  if (rig.startsWith('optimized')) {
    const source = JSON.parse(readFileSync(new URL('agentic3d/result.json', import.meta.url)))
    bindLegs(source, rig.endsWith('tall'))
    models.push(rotatingLoads(source.parts))
  }
  for (const loads of models)
    for (const hz of rates) {
      const report = await auditGlbSupport(bytes, supportCheck(loads, hz))
      if ((rig.startsWith('dense') || rig.startsWith('optimized')) && !report.passed)
        throw Error('Support regression ' + rig + ' ' + hz)
      console.log(
        rig,
        report.totalKg,
        loads[0].inertiaKgMm2 ? 'spin' : 'points',
        hz,
        report.failures,
        report.sampleCount,
        Math.min(...report.timeline.map((t) => t.marginMm)),
        [...new Set(report.timeline.flatMap((t) => t.failures))],
      )
    }
}
