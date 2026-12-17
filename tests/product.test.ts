import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { evaluate, glb, openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }

const box = { shape: 'box', material: 'clay', dimensions: [2, 4, 6], position: [0, 0, 0] }
const frame = evaluate({
  ...example,
  parts: {
    stage: { ...box, dimensions: [100, 100, 100] },
    base: { ...box, rotation: [0, 90, 0] },
    top: { ...box, position: [0, 0, 6] },
  },
})
const product = { exclude: ['stage'], heightMm: 200 }
test('static product scales transformed geometry and spacing uniformly without mutating the source', async () => {
  const before = structuredClone(frame)
  const bytes = await glb(frame, { product })
  assert.deepEqual(bytes, await glb(frame, { product: { include: ['base', 'top'], heightMm: 200 } }))
  const root = (await new NodeIO().readBinary(bytes)).getRoot()
  assert.equal(root.listCameras().length, 0)
  assert.equal(root.listExtensionsUsed().length, 0)
  assert.deepEqual(
    root
      .listNodes()
      .filter((n) => n.getMesh())
      .map((n) => n.getName())
      .sort(),
    ['base', 'top'],
  )
  const { min, max } = getBounds(root.listScenes()[0])
  for (const [i, expected] of [0.12, 0.2, 0.08].entries())
    assert.ok(Math.abs(max[i] - min[i] - expected) < 1e-7)
  assert.deepEqual(frame, before)
  for (const options of [
    { include: ['missing'] },
    { ...product, include: ['top'] },
    { exclude: ['base', 'top', 'stage'] },
    { heightMm: 0 },
  ])
    await assert.rejects(glb(frame, { product: options }))
  await assert.rejects(glb(frame, { product, shot: true }), /static/)
  await assert.rejects(glb(frame, { product, motion: {} }), /static/)
})
test('command exports keep full source and record product selection in the manifest', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const source = JSON.stringify(frame.scene)
  const compiled = await studio.call('compile_glb', { source, product })
  assert.equal(compiled.instances, 2)
  assert.equal(compiled.product?.scale, 20)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: frame.scene,
    label: 'Product',
  })
  const saved = await studio.call('export', { revision, product })
  assert.deepEqual(readFileSync(saved.asset), readFileSync(compiled.asset))
  assert.ok(JSON.parse(readFileSync(saved.project, 'utf8')).parts.stage)
  const manifest = JSON.parse(readFileSync(saved.manifest, 'utf8'))
  assert.equal(manifest.shot, false)
  assert.deepEqual(manifest.product, compiled.product)
})

test('GLB shares exact attribute streams across separate meshes while keeping distinct data', async () => {
  const { model, scene } = frame
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]
  const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1]
  const first = { positions, normals, indices: [0, 1, 2] }
  const meshes = {
    first,
    second: { ...first, positions: [0, 0, 0, 2, 0, 0, 0, 1, 0] },
    third: { ...first, indices: [0, 2, 1], normals: normals.map((n) => -n) },
    fourth: { ...first, positions: [...positions], indices: [...first.indices], normals: [...normals] },
  }
  const objects = Object.fromEntries(
    Object.keys(meshes).map((mesh) => [mesh, { ...model.objects.base, mesh }]),
  )
  const bytes = await glb({ scene, model: { objects, meshes } }, { shot: false })
  const root = (await new NodeIO().readBinary(bytes)).getRoot()
  const [a, b, c, d] = root.listMeshes().map((m) => m.listPrimitives()[0])
  assert.equal(root.listAccessors().length, 6)
  assert.equal(a.getIndices(), b.getIndices())
  assert.equal(a.getAttribute('NORMAL'), b.getAttribute('NORMAL'))
  assert.equal(a.getAttribute('POSITION'), c.getAttribute('POSITION'))
  assert.equal(a.getAttribute('POSITION'), d.getAttribute('POSITION'))
  assert.deepEqual(Array.from(b.getAttribute('POSITION')!.getArray()!), meshes.second.positions)
  assert.deepEqual(Array.from(c.getIndices()!.getArray()!), meshes.third.indices)
  assert.deepEqual(Array.from(c.getAttribute('NORMAL')!.getArray()!), meshes.third.normals)
})

for (const host of ['sdk', 'native'])
  test(
    host + ' product review opens offline, responds to controls and downloads exact GLB',
    { skip: !process.env.TEST_CHROME || (host === 'native' && !process.env.TEST_NATIVE) },
    async (t) => {
      const { chromium } = await import('playwright-core')
      const { pathToFileURL } = await import('node:url')
      const studio = openStudio()
      t.after(() => studio.close())
      const request = {
        source: JSON.stringify(frame.scene),
        product: { ...product, review: true, turntableSeconds: 4 },
      }
      const { asset, review } =
        host === 'native'
          ? JSON.parse(
              (await import('node:child_process')).execFileSync(
                process.env.TEST_NATIVE!,
                ['compile_glb', '-'],
                {
                  input: JSON.stringify({ ...request, shot: false }),
                  encoding: 'utf8',
                },
              ),
            )
          : await studio.call('compile_glb', request)
      assert.ok(review)
      const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
      t.after(() => browser.close())
      const page = await browser.newPage({ viewport: { width: 600, height: 500 } })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.context().setOffline(true)
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      await page.goto(pathToFileURL(review).href)
      await page.waitForFunction(
        () => document.querySelector('output')!.textContent!.includes('triangles'),
        null,
        { timeout: 10000 },
      )
      assert.match(await page.locator('output').innerText(), /120.00 × 200.00 × 80.00 mm/)
      const canvas = page.locator('canvas')
      const still = await canvas.screenshot()
      await page.getByText('Play turntable').click({ timeout: 3000 })
      await page.waitForTimeout(350)
      await page.getByText('Pause turntable').click({ timeout: 3000 })
      const original = await canvas.screenshot()
      assert.notDeepEqual(original, still)
      assert.deepEqual(await canvas.screenshot(), original)
      await page.locator('#wire').click()
      assert.notDeepEqual(await canvas.screenshot(), original)
      await page.locator('#wire').click()
      await page.locator('input').press('End')
      assert.notDeepEqual(await canvas.screenshot(), original)
      await page.locator('#reset').click()
      assert.equal(await page.locator('input').inputValue(), '0')
      const download = page.waitForEvent('download')
      await page.locator('a').click()
      assert.deepEqual(readFileSync(await (await download).path()), readFileSync(asset))
      assert.deepEqual(errors, [])
    },
  )

test('turntable rotates around the scaled selection center and keeps the original geometry', async () => {
  const { verifyTurntable } = await import(
    new URL('../benchmarks/headphones/turntable.mjs', import.meta.url).href
  )
  const shifted = evaluate({
    ...example,
    parts: {
      stage: box,
      part: { ...box, position: [30, -57, 3] },
      detail: { ...box, position: [28, -61, 7] },
    },
  })
  const source = await glb(shifted, { product })
  const output = await glb(shifted, { product: { ...product, turntableSeconds: 3.5 } })
  await verifyTurntable(source, output, 3.5)
  await assert.rejects(verifyTurntable(source, output, 4))
  for (const turntableSeconds of [0, -1, Infinity, NaN, 3601])
    await assert.rejects(glb(shifted, { product: { turntableSeconds } }))
})
