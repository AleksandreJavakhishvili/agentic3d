import { home } from './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../src/store.js'
import { startViewer } from '../src/server.js'
import { shots, savedShot } from '../src/gallery.js'

test('live gallery exposes previews and only the committed native delivery', async (t) => {
  const store = new Store()
  t.after(() => store.close())
  const { origin, server } = await startViewer()
  t.after(() => {
    server.close()
  })
  const winner = 'r1-save-12-123-0',
    loser = 'r1-save-13-124-0',
    preview = 'r1-12-122-0',
    sdk = 'r1-A12',
    invalid = 'r1-wrong'
  for (const [time, id] of [sdk, preview, winner, loser, invalid].entries()) {
    const dir = join(home, 'renders', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'shot.json'),
      JSON.stringify({
        ...store.get(),
        id: id === invalid ? winner : id,
        width: 96,
        height: 72,
        time,
        previewHash: 'private',
        previewRecipe: {},
      }),
    )
    writeFileSync(join(dir, 'render.png'), id)
  }
  const state = () => fetch(origin + '/api/state')
  async function hidden(id: string) {
    await assert.rejects(savedShot(store, 1, id), /Unknown render/)
    for (const path of ['/shots/' + id + '.png', '/api/model/1/' + id + '.glb'])
      assert.equal((await fetch(origin + path)).status, 404)
  }
  const before = await state()
  assert.deepEqual(
    (await shots(1, store)).map((s) => s.id),
    [sdk, preview],
  )
  await hidden(winner)
  const db = new DatabaseSync(join(home, 'studio.sqlite'))
  try {
    db.exec('CREATE TABLE revision_deliveries(revision INTEGER PRIMARY KEY,render_id TEXT NOT NULL)')
    db.prepare('INSERT INTO revision_deliveries VALUES(1,?)').run(winner)
  } finally {
    db.close()
  }
  const after = await state()
  assert.notEqual(after.headers.get('etag'), before.headers.get('etag'))
  const list = (await after.json()).shots
  assert.deepEqual(
    list.map((s: { id: string }) => s.id),
    [sdk, preview, winner],
  )
  for (const shot of list) {
    assert.ok(!('previewHash' in shot || 'previewRecipe' in shot))
    assert.equal(await (await fetch(origin + '/shots/' + shot.id + '.png')).text(), shot.id)
  }
  await hidden(loser)
  await hidden(invalid)
  await hidden('r1-%2e%2e')
})
