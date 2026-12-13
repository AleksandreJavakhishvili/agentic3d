import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { gameSchema, inputSchema, packageGame, playGame, validateGame } from '../src/game.js'
import { evaluate } from '../src/scene.js'
import { z } from 'zod'
import { sceneSchema, patchSchema } from '../src/schema.js'
import relay from '../examples/game-relay.json' with { type: 'json' }
import example from '../examples/game.json' with { type: 'json' }

function frame(settings = example.game) {
  return evaluate({ ...example, game: settings })
}
const move = (x: number, y: number, ticks: number) => ({ x, y, ticks })
test('Pearl Lagoon is winnable, deterministic and frozen after the final pickup', () => {
  const f = frame()
  const route = [
    move(1, 0, 160),
    move(0, 1, 100),
    move(-1, 0, 160),
    move(1, 0, 60),
    move(0, -1, 50),
    move(1, 0, 20),
  ]
  const end = playGame(f, route)
  assert.deepEqual(end, playGame(f, [...route, move(0, 1, 600)]))
  assert.partialDeepStrictEqual(end, { won: true, collected: example.game.pickups, total: 4 })
  assert.partialDeepStrictEqual(playGame(f, []), { won: false, collected: [], x: -8, y: -5, ticks: 0 })
})
test('floor clipping, blocked movement and normalized diagonals', () => {
  const f = frame()
  assert.partialDeepStrictEqual(playGame(f, [move(-1, -1, 200)]), { x: -10.2, y: -7.2 })
  const hit = playGame(f, [move(0, 1, 40), move(1, 0, 100)]) as { x: number }
  assert.ok(Math.abs(hit.x + 5.8) < 1e-9)
  const { x, y } = playGame(f, [move(1, 1, 10)]) as { x: number; y: number }
  assert.ok(Math.abs(Math.hypot(x + 8, y + 5) - 1) < 1e-9)
})
test('invalid roles, speeds and inputs fail before play', () => {
  const g = example.game
  assert.throws(() => validateGame(frame({ ...g, player: 'missing' })), /Unknown/)
  assert.throws(() => validateGame(frame({ ...g, pickups: [g.player] })), /Duplicate/)
  assert.throws(() => validateGame(frame({ ...g, speed: 1000 })), /speed/)
  assert.throws(() => validateGame(frame({ ...g, floor: 'bank0', obstacles: [] })), /Outside/)
  assert.throws(() => gameSchema.parse({ ...g, script: 'x' }))
  assert.throws(() => inputSchema.parse([move(2, 0, 1)]))
  assert.throws(() => playGame(frame(), [move(1, 0, 0)]))
})

test('Vite emits independent single-file artifacts with inert scene text', async (t) => {
  const f = frame()
  f.scene.name = '</script><script>alert(1)</script>'
  const paths = []
  for (let i = 0; i < 2; i++) {
    const { html } = await packageGame(f, 9)
    const folder = dirname(html)
    t.after(() => rm(folder, { recursive: true, force: true }))
    paths.push(folder)
    assert.deepEqual(await readdir(folder), ['index.html'])
    assert.ok(!(await readFile(html, 'utf8')).includes(f.scene.name))
  }
  assert.notEqual(paths[0], paths[1])
})
test(
  'offline Chrome plays the exported file with keyboard and touch',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(frame({ ...example.game, pickups: ['east'], speed: 24 }), 7)
    t.after(() => rm(dirname(html), { recursive: true, force: true }))
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({
      offline: true,
      hasTouch: true,
      viewport: { width: 390, height: 820 },
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (req.url() !== pathToFileURL(html).href) errors.push(req.url())
    })
    page.setDefaultTimeout(10000)
    await page.goto(pathToFileURL(html).href)
    await page.waitForSelector('canvas')
    await page.keyboard.down('ArrowRight')
    await page.waitForSelector('#win')
    await page.keyboard.up('ArrowRight')
    await page.getByText('Play again').tap()
    await page.waitForSelector('#win', { state: 'hidden' })
    const box = await page.getByRole('button', { name: 'Right' }).boundingBox()
    assert.ok(box)
    const client = await page.context().newCDPSession(page)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + 10, y: box.y + 10 }],
    })
    await page.waitForSelector('#win')
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.keyboard.press('r')
    await page.waitForSelector('#win', { state: 'hidden' })
    assert.equal(await page.locator('output').textContent(), '◆ 0 / 1')
    assert.deepEqual(errors, [])
  },
)

test('scene and patch schemas expose optional strict game rules', () => {
  const g = relay.game
  assert.deepEqual(patchSchema.parse({ game: g }), { game: g })
  assert.deepEqual(patchSchema.parse({ game: null }), { game: null })
  assert.partialDeepStrictEqual(gameSchema.parse(example.game), {
    doors: [],
    checkpoints: [],
    hazards: [],
  })
  for (const schema of [sceneSchema, patchSchema]) {
    const json = z.toJSONSchema(schema, { io: 'input' })
    const game = JSON.stringify(json.properties?.game)
    for (const field of ['doors', 'switches', 'checkpoints', 'hazards']) assert.ok(game.includes(field))
  }
  for (const door of [
    { object: 'gate', switches: [] },
    { ...g.doors[0], script: 'x' },
  ])
    assert.throws(() => gameSchema.parse({ ...g, doors: [door] }))
  for (const switches of [['missing'], ['relay', 'relay'], ['orb']])
    assert.throws(
      () => evaluate({ ...relay, game: { ...g, doors: [{ object: 'gate', switches }] } }),
      /Unknown|Duplicate/,
    )
  assert.throws(() => evaluate({ ...relay, game: { ...g, hazards: ['west'] } }), /Duplicate/)
  const placeWest = (position: number[]) =>
    evaluate({ ...relay, parts: { ...relay.parts, west: { ...relay.parts.west, position } } })
  assert.throws(() => placeWest([-5, 0, 1]), /Blocked checkpoint/)
  assert.throws(() => placeWest([-10, -6, 1]), /overlaps/)
  assert.throws(() => placeWest([40, 0, 1]), /Outside/)
})

const up = move(0, 1, 120),
  across = move(1, 0, 200),
  down = move(0, -1, 120)
test('Aurora Relay opens the gate, retries at spawn or checkpoint, and freezes on completion', () => {
  const f = evaluate(relay)
  assert.partialDeepStrictEqual(playGame(f, [move(1, 0, 33)]), { failures: 1, x: -10, y: -6, ticks: 33 })
  const retry = [up, move(1, 0, 50), move(0, -1, 43)]
  assert.partialDeepStrictEqual(playGame(f, retry), {
    activated: ['relay'],
    opened: ['gate'],
    checkpoints: ['west'],
    failures: 1,
    x: -5,
    y: 6,
  })
  assert.partialDeepStrictEqual(playGame(f, [up, across]), {
    collected: ['spark'],
    won: false,
    checkpoints: ['west'],
  })
  const route = [...retry, move(1, 0, 150), down]
  const win = playGame(f, route)
  assert.partialDeepStrictEqual(win, {
    won: true,
    checkpoints: ['west', 'east'],
    checkpointTotal: 2,
    failures: 1,
  })
  assert.deepEqual(win, playGame(f, [...route, up]))
  assert.partialDeepStrictEqual(playGame(f, []), {
    opened: [],
    activated: [],
    checkpoints: [],
    failures: 0,
  })
})
test('early pads are ignored and shared switches can unlock separate doors', () => {
  const reversed = evaluate({ ...relay, game: { ...relay.game, checkpoints: ['east', 'west'] } })
  assert.partialDeepStrictEqual(playGame(reversed, [up, across, down]), {
    won: false,
    checkpoints: ['east'],
  })
  const f = evaluate({
    ...relay,
    game: {
      ...relay.game,
      checkpoints: [],
      obstacles: relay.game.obstacles.slice(1),
      doors: [
        { object: 'gate', switches: ['relay', 'west'] },
        { object: 'spine', switches: ['relay'] },
      ],
    },
  })
  assert.partialDeepStrictEqual(playGame(f, [up]), { activated: ['relay'], opened: ['spine'] })
  assert.partialDeepStrictEqual(playGame(f, [up, across]), { opened: ['spine', 'gate'], won: true })
  const locked = evaluate({
    ...relay,
    game: { ...relay.game, checkpoints: [], doors: [{ object: 'gate', switches: ['east'] }] },
  })
  assert.partialDeepStrictEqual(playGame(locked, [up, across]), { opened: [], x: -1.05, won: false })
})

test(
  'offline Chrome retries and completes Aurora Relay',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(evaluate(relay), 8)
    t.after(() => rm(dirname(html), { recursive: true, force: true }))
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 600 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (req.url() !== pathToFileURL(html).href) errors.push(req.url())
    })
    await page.goto(pathToFileURL(html).href)
    const score = page.locator('output')
    await score.filter({ hasText: 'Retries 0' }).waitFor()
    async function hold(key: string, until: string) {
      await page.keyboard.down(key)
      await score.filter({ hasText: until }).waitFor()
      await page.keyboard.up(key)
    }
    await hold('ArrowRight', 'Retries 1')
    await page.keyboard.press('r')
    await score.filter({ hasText: 'Retries 0' }).waitFor()
    await hold('ArrowUp', 'Switches 1 / 1')
    await hold('ArrowRight', '◆ 1 / 1')
    assert.equal(await page.locator('#win').isVisible(), false)
    await hold('ArrowDown', 'Pads 2 / 2')
    await page.waitForSelector('#win')
    await page.keyboard.press('r')
    await score.filter({ hasText: 'Switches 0 / 1' }).waitFor()
    assert.deepEqual(errors, [])
  },
)
