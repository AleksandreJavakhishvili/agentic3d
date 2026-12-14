import { home } from './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { build } from 'vite'
import { chromium } from 'playwright-core'
import { Store } from '../src/store.js'
import { openStudio } from '../src/sdk.js'
import { compareRevisions, reviewEdit } from '../src/revisions.js'
import { startViewer } from '../src/server.js'
import { sha256 } from '../src/digest.js'
const page = { limit: 30, offset: 0 }

test('review disjoint and explicit overlapping writes without bypassing the commit guard', (t) => {
  const path = join(home, 'agents.sqlite')
  const a = new Store(path),
    b = new Store(path)
  t.after(() => {
    a.close()
    b.close()
  })
  const base = a.get().revision
  const exposure = a.get().scene.exposure
  const latest = a.edit(base, 'light', { exposure: 0, lights: { key: { power: 100 } } })
  const changes = { lights: { key: { size: 30 } } }
  const result = reviewEdit(b, base, changes, page)
  assert.equal(result.canApply, true)
  assert.equal(result.revision, latest.revision)
  assert.deepEqual(result.changes, [
    { path: '/lights/key/size', kind: 'changed', before: 23, after: 30 },
  ])
  assert.deepEqual(reviewEdit(b, base, { exposure, lights: { key: { power: 10 } } }, page).conflicts, [
    '/exposure',
    '/lights/key/power',
  ])
  const already = reviewEdit(b, base, { exposure: 0 }, page)
  assert.equal(already.canApply, true)
  assert.equal(already.total, 0)
  assert.equal(b.history().length, 2)
  a.edit(latest.revision, 'race', { name: 'newer' })
  assert.throws(() => b.edit(result.revision, 'race lost', changes), /conflict/)
  const retry = reviewEdit(b, base, changes, page)
  const saved = b.edit(retry.revision, 'resize', changes)
  assert.equal(saved.scene.lights.key.power, 100)
  assert.equal(saved.scene.name, 'newer')
})

test('replay checks references and reports deleted targets and simultaneous additions', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const part = {
    shape: 'box' as const,
    dimensions: [2, 2, 2] as [number, number, number],
    position: [0, 0, 0] as [number, number, number],
    material: 'metal',
  }
  const initial = db.edit(1, 'place', { parts: { stand: part } })
  db.edit(initial.revision, 'remove', { parts: { stand: null, table: part } })
  const child = reviewEdit(
    db,
    initial.revision,
    { parts: { child: { ...part, parent: 'stand' } } },
    page,
  )
  assert.equal(child.canApply, false)
  assert.match('error' in child ? child.error : '', /parent/)
  const deleted = reviewEdit(db, initial.revision, { parts: { stand: { material: 'stone' } } }, page)
  assert.deepEqual(deleted.conflicts, ['/parts/stand'])
  assert.equal(deleted.canApply, false)
  const duplicate = reviewEdit(
    db,
    initial.revision,
    { parts: { table: { ...part, material: 'stone' } } },
    page,
  )
  assert.deepEqual(duplicate.conflicts, ['/parts/table'])
  assert.equal(duplicate.canApply, false)
})

test('pinned pages and digests keep array payloads bounded', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: Array(300).fill([0, 1, 2]).flat() }
  db.edit(1, 'mesh', { assets: { tri: mesh } })
  const normals = Array(9).fill(1)
  const indices = Array(301).fill([0, 1, 2]).flat()
  db.edit(2, 'extend', { assets: { tri: { ...mesh, indices, normals } }, exposure: 0 })
  db.edit(3, 'unrelated', { name: 'new name' })
  const first = compareRevisions(db, 2, 3, { offset: 0, limit: 1 })
  assert.equal(first.total, 3)
  const data = JSON.stringify(indices)
  assert.deepEqual(first.changes[0].after, { bytes: Buffer.byteLength(data), sha256: sha256(data) })
  const tail = compareRevisions(db, 2, 3, { offset: 1, limit: 5 })
  assert.equal(tail.changes[0].path, '/assets/tri/normals')
  assert.equal(tail.changes[0].kind, 'added')
  assert.equal(compareRevisions(db, 3, 2, page).changes[1].kind, 'removed')
  assert.deepEqual(reviewEdit(db, 2, { recomputeNormals: { tri: 60 } }, page).conflicts, ['/assets/tri'])
  assert.equal(compareRevisions(db, 2, undefined, page).total, 4)
  assert.equal(compareRevisions(db, 2, 2, page).total, 0)
})

test(
  'viewer compares pinned revisions, paginates and follows edits',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const dist = join(home, 'viewer')
    await build({ configFile: false, logLevel: 'error', build: { outDir: dist } })
    const { origin, server } = await startViewer({ dist })
    t.after(() => server.close())
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const tab = await browser.newPage()
    tab.setDefaultTimeout(8000)
    const errors: string[] = []
    tab.on('pageerror', (e) => errors.push(e.message))
    const first = await fetch(origin + '/api/state')
    const tag = first.headers.get('etag')
    assert.ok(tag)
    await first.json()
    const poll = () => fetch(origin + '/api/state', { headers: { 'If-None-Match': tag } })
    const cached = await poll()
    assert.equal(cached.status, 304)
    assert.equal(await cached.text(), '')
    await tab.goto(origin)
    await tab.click('#inspect')
    await tab.click('#history summary')
    await tab.waitForSelector('canvas')
    const pixels = () =>
      tab.locator('canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
    const initial = await pixels()
    await tab.click('#fit')
    assert.ok(initial !== (await pixels()))
    await tab.click('#reset')
    assert.ok(initial === (await pixels()))
    const status = tab.locator('#historyStatus')
    await status.getByText('No earlier saved revisions.').waitFor()
    const materials = Object.fromEntries(
      Array.from({ length: 35 }, (_, i) => [
        'color' + i,
        { kind: 'matte' as const, roughness: 0.5, color: '#eeeeee' },
      ]),
    )
    const { revision } = await studio.call('edit', {
      base: 1,
      label: '<img src=x>',
      changes: { materials },
    })
    await tab.waitForFunction(() => document.querySelectorAll('#historyChanges li').length === 30)
    assert.equal(await status.innerText(), '1–30 of 35 changes')
    await tab.click('#historyNext')
    await tab.waitForFunction(() => document.querySelectorAll('#historyChanges li').length === 5)
    const changed = await poll()
    assert.equal(changed.status, 200)
    assert.notEqual(changed.headers.get('etag'), tag)
    assert.equal((await changed.json()).revision, revision)
    const reply = await fetch(origin + '/api/diff/1/2/30')
    assert.deepEqual(await reply.json(), await studio.call('diff', { base: 1, revision, offset: 30 }))
    assert.equal((await fetch(origin + '/api/diff/1/300/0')).status, 404)
    assert.equal((await fetch(origin + '/api/history', { method: 'POST' })).status, 403)
    await studio.call('edit', { base: revision, label: 'Change EV', changes: { exposure: 0 } })
    await tab.waitForFunction(() =>
      document.querySelector('#historyHead')?.textContent?.includes('Rev 3'),
    )
    await tab.selectOption('#historyBase', '2')
    await tab.waitForFunction(
      () => document.querySelector('#historyStatus')?.textContent === '1–1 of 1 change',
    )
    assert.match(await tab.innerText('#historyChanges'), /exposure/)
    assert.equal(await tab.locator('#history img').count(), 0)
    await tab.setViewportSize({ width: 390, height: 820 })
    await tab.screenshot({ path: join(home, 'history.png') })
    assert.equal(await tab.locator('aside').evaluate((el) => el.scrollWidth > el.clientWidth + 1), false)
    assert.deepEqual(errors, [])
  },
)
