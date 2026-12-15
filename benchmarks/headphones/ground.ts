// Leave the artist scenes untouched. Verify placement with both kernel
// bindings, then independently clip the contact surfaces to the plane.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evaluate, groundAssembly } from '../../src/sdk.js'
import { rigidWasmFile } from '../../src/portable/files.js'
import { measureSupport } from '../../src/support.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'
const out = process.argv[2]
if (!out) throw Error('Pass a separate output directory')
mkdirSync(out, { recursive: true })
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const reports = []
for (const [design, floor, objects] of [
  ['full', 'part1', ['part6', 'part43']],
  ['subject', 'part219', ['part6', 'part107']],
] as const) {
  const read = (file: string) => readFileSync(new URL(design + '/' + file, import.meta.url))
  const source = evaluate(JSON.parse(read('scene.json').toString()))
  const options = { floor, loadXY: [0, 0] as [number, number] }
  const { frame, report } = groundAssembly(source, options)
  assert.deepEqual(groundAssembly(source, options, wasm).report, report)
  const support = measureSupport(frame, {
    objects: [...objects],
    planeZ: report.planeZ,
    tolerance: report.tolerance,
  })
  assert.ok(support.allSeated)
  assert.equal(report.verified.embedded, 0)
  assert.equal(groundAssembly(frame, { floor }).report.deltaZ, 0)
  const sensitivity = [0.0001, 0.001, 0.01, 0.1].map((tolerance) => {
    const measure = (y: number) =>
      measureSupport(
        frame,
        { objects: [...objects], planeZ: report.planeZ, tolerance, loadXY: [0, y] },
        0,
      ).marginMm
    const centered = measure(0)
    if (tolerance === report.tolerance) assert.equal(centered, report.footprint?.marginMm)
    return { tolerance, centered, shifted: measure(0.1) }
  })
  reports.push({ design, floor, ...report, namedContacts: support.parts, sensitivity })
  writeFileSync(join(out, design + '.json'), JSON.stringify(frame.scene))
  if (!report.deltaZ) continue
  const { png } = await traceImage(frame, {
    width: 1024,
    height: 1024,
    samples: 64,
    backend: 'metal',
    sampler: 'progressive',
    denoise: true,
    toneMapping: 'filmic',
  })
  const { html } = reviewPair({ label: 'Original', png: read('result.png') }, { label: 'Grounded', png })
  writeFileSync(join(out, design + '.html'), html)
  writeFileSync(join(out, design + '.png'), png)
}
writeFileSync(join(out, 'clearance.json'), JSON.stringify(reports, null, 2) + '\n')
