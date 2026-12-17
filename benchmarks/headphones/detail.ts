// Compare the same grounded frame and camera at two delivery resolutions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import { evaluate, productReview } from '../../src/sdk.js'
import { encodeGlb } from '../../src/glb.js'
import { rigidWasmFile } from '../../src/portable/files.js'
import { productSelection } from '../../src/product.js'

const validator = createRequire(import.meta.url)('gltf-validator')
if (!process.argv[2]) throw Error('Pass an output directory')
const out = resolve(process.argv[2])
mkdirSync(out, { recursive: true })
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
async function views(file: string) {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } })
  try {
    await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() =>
      document.querySelector('output')!.textContent!.includes('triangles'),
    )
    const canvas = page.locator('canvas')
    const captures = []
    for (const dx of [0, 130, -265]) {
      if (dx) {
        await page.mouse.move(400, 400)
        await page.mouse.down()
        await page.mouse.move(400 + dx, 425)
        await page.mouse.up()
      }
      captures.push(PNG.sync.read(await canvas.screenshot()))
    }
    return captures
  } finally {
    await page.close()
  }
}
function compare(a: PNG, b: PNG) {
  assert.equal(a.width, b.width)
  assert.equal(a.height, b.height)
  let sum = 0,
    changed = 0
  for (let i = 0; i < a.data.length; i += 4) {
    let peak = 0
    for (let j = 0; j < 3; j++) {
      const diff = Math.abs(a.data[i + j] - b.data[i + j])
      sum += diff
      peak = Math.max(peak, diff)
    }
    if (peak > 10) changed++
  }
  const pixels = a.width * a.height
  return { meanAbsoluteRgb: sum / (3 * pixels), fractionOver10: changed / pixels }
}
const native = process.env.TEST_NATIVE
function nativeExport(binary: string, source: string, product: object) {
  const result = JSON.parse(
    execFileSync(binary, ['compile_glb', '-'], {
      input: JSON.stringify({ source, shot: false, product: { ...product, review: true } }),
      env: { ...process.env, AGENTIC3D_HOME: out },
      encoding: 'utf8',
    }),
  )
  return { bytes: readFileSync(result.asset), product: result.product, review: result.review as string }
}
const reports = []
try {
  for (const [design, floor] of [
    ['full', 'part1'],
    ['subject', 'part219'],
  ]) {
    const source = readFileSync(new URL('repeat-' + design + '/scene.json', import.meta.url), 'utf8')
    const frame = evaluate(JSON.parse(source))
    const options = { heightMm: 200, exclude: [floor] }
    const product = { ...options, maxDeviationMm: 0.1 }
    const base = native
      ? nativeExport(native, source, options)
      : await encodeGlb(frame, { product: options })
    const reduced = native ? nativeExport(native, source, product) : await encodeGlb(frame, { product })
    const detail = reduced.product!.detail!
    const reference = productSelection(frame.model, product, wasm).report
    if (native) {
      for (const field of ['triangles', 'sourceTriangles', 'reducedMeshes'] as const)
        assert.equal(detail[field], reference.detail![field])
      assert.ok(Math.abs(detail.worstDeviationMm - reference.detail!.worstDeviationMm) < 1e-7)
    } else assert.deepEqual(reference, reduced.product)
    assert.ok(
      detail.worstDeviationMm <= product.maxDeviationMm && detail.triangles < detail.sourceTriangles,
    )
    const { issues } = await validator.validateBytes(reduced.bytes)
    assert.equal(issues.numErrors, 0)
    assert.equal(issues.numWarnings, 0)
    const pair = []
    for (const [label, asset] of [
      ['exact', base],
      ['light', reduced],
    ] as const) {
      const file = join(out, design + '-' + label + '.html')
      writeFileSync(
        file,
        'review' in asset ? readFileSync(asset.review) : await productReview(asset.bytes),
      )
      pair.push(await views(file))
    }
    reports.push({
      design,
      limitMm: product.maxDeviationMm,
      ...detail,
      beforeBytes: base.bytes.length,
      afterBytes: reduced.bytes.length,
      views: pair[0].map((a, i) => compare(a, pair[1][i])),
    })
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify(reports, null, 2))
