import { tsImport } from 'tsx/esm/api'
import { extrusionCatch, meshCatch } from '../verification/mesh-catch.mjs'
import { tiltingPlatform, landingHeight } from '../verification/tilting-platform.mjs'
import { turningBridge } from '../verification/turning-bridge.mjs'
import { diagonalLift } from '../verification/diagonal-lift.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const cli = 'native-agent/target/debug/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const wasm = 'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm'
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const browser = await chromium.launch({ channel: 'chrome' })
const dir = mkdtempSync(join(tmpdir(), 'web-player-'))
const env = { ...process.env, AGENTIC3D_HOME: dir, AGENTIC3D_WEB_PLAYER: wasm, PATH: '' }
function call(name, args) {
  const input =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n'
  return JSON.parse(execFileSync(cli, [], { env, input, maxBuffer: 5000000 })).result
}
const gpu = process.argv.includes('--gpu')
async function compareFrame(page, png) {
  const capture = gpu ? (await page.screenshot()).toString('base64') : null
  return page.evaluate(
    async ([png, capture]) => {
      const canvas = document.querySelector('canvas')
      const { width, height } = canvas
      async function pixels(data) {
        let ctx
        if (data) {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
          if (image.width !== width || image.height !== height) throw Error('Preview size mismatch')
          ctx = new OffscreenCanvas(width, height).getContext('2d')
          ctx.drawImage(image, 0, 0)
        } else ctx = canvas.getContext('2d')
        return ctx.getImageData(0, 0, width, height).data
      }
      const actual = await pixels(capture),
        preview = await pixels(png)
      let total = 0
      for (let i = 0; i < actual.length; i++) total += Math.abs(actual[i] - preview[i])
      return total / (width * height * 3)
    },
    [png, capture],
  )
}
try {
  const listed = (player) =>
    JSON.parse(execFileSync(cli, ['help'], { env: { ...env, AGENTIC3D_WEB_PLAYER: player } })).tools.some(
      (t) => t.name === 'export_game',
    )
  assert.equal(listed(''), false)
  assert.equal(listed(wasm), true)
  assert.equal(call('export_game', {}).isError, true)
  const page = await browser.newPage({ offline: true, viewport: { width: 960, height: 640 } })
  if (gpu) {
    await page.addInitScript(() => {
      const request = GPUAdapter.prototype.requestDevice
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args)
        window.loseDevice = () => device.destroy()
        return device
      }
    })
    page.on('console', (msg) => console.log(msg.text().slice(0, 200)))
  }
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  for (const name of ['orchard', 'tempo', 'prism-lock', 'glide-relay', 'lantern-run', 'signal-run', 'beacon-steps', 'skywell', 'tide-dial', 'porter', 'switchline', 'canal-sprint', 'solara']) {
    const scene = name === 'solara'
      ? (await tsImport('../examples/solara.ts', import.meta.url)).solara()
      : read('examples/' + name + '.json')
    const route = name === 'solara' ? 'canal-sprint' : name
    const { inputs } = read('examples/replays/' + route + '.json')
    const expected = JSON.parse(
      execFileSync(cli, ['replay_game', '-'], {
        input: JSON.stringify({ scene, inputs }),
      }),
    )
    let source = { scene }
    if (name === 'orchard') {
      const saved = call('replace', { base: 1, label: 'Game', scene, select: [] })
      source = { revision: JSON.parse(saved.content[0].text).revision, changes: { name: 'Review copy' } }
      for (const invalid of [
        { scene },
        { winningInputs: [] },
        { winningInputs: [{ ticks: 1, x: 0, y: 0 }] },
        { player: wasm },
        { output: 'file.html' },
      ]) {
        assert.equal(call('export_game', { ...source, ...invalid }).isError, true)
      }
      const edit = { base: 2, label: 'Review', changes: source.changes, select: ['/name'] }
      for (const deliver of [
        { winningInputs: inputs, width: 100 },
        { winningInputs: [{ ticks: 1, x: 0, y: 0 }] },
        { winningInputs: null },
      ]) {
        assert.equal(call('edit', { ...edit, deliver }).isError, true)
      }
      assert.equal(JSON.parse(call('inspect', { select: [] }).content[0].text).revision, 2)
      assert.ok(!readdirSync(dir).includes('exports'))
      const deliver = { winningInputs: inputs }
      const result = call('edit', { ...edit, deliver })
      assert.equal(result.content.length, 1)
      const delivery = JSON.parse(result.content[0].text)
      assert.equal(delivery.revision, 3)
      assert.equal(delivery.fields['/name'].value, 'Review copy')
      assert.equal(delivery.frame.status, 'won')
      assert.deepEqual(read(delivery.replay), { inputs })
      const current = JSON.parse(call('inspect', {}).content[0].text).scene
      assert.deepEqual(read(delivery.project), current)
      assert.equal(call('edit', { ...edit, deliver }).isError, true)
      assert.equal(readdirSync(join(dir, 'exports')).length, 1)
      const repeat = call('export_game', { revision: 3, winningInputs: inputs, inline: false })
      assert.equal(repeat.content.length, 1)
      const duplicate = JSON.parse(repeat.content[0].text)
      assert.equal(duplicate.sha256, delivery.sha256)
      assert.deepEqual(readFileSync(duplicate.png), readFileSync(delivery.png))
      const undo = call('restore', { base: 3, revision: 2, label: 'Undo', deliver })
      assert.equal(JSON.parse(undo.content[0].text).revision, 4)
      assert.equal(JSON.parse(call('inspect', {}).content[0].text).scene.name, scene.name)
      const initial = JSON.parse(
        execFileSync(cli, ['export_game', '-'], { env, input: JSON.stringify(source) }),
      )
      assert.equal(initial.frame.ticks, 0)
      assert.equal(initial.revision, 2)
      const savedScene = JSON.parse(call('inspect', { revision: 2 }).content[0].text).scene
      assert.equal(savedScene.name, scene.name)
    }
    const exported = call('export_game', { ...source, winningInputs: inputs })
    assert.ok(!exported.isError, exported.content[0].text)
    const receipt = JSON.parse(exported.content[0].text)
    const output = receipt.asset
    const bytes = readFileSync(output)
    assert.equal(bytes.length, receipt.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), receipt.sha256)
    assert.equal(exported.content[1].data, readFileSync(receipt.png).toString('base64'))
    assert.deepEqual(receipt.frame, { status: expected.status, ticks: expected.ticks, score: expected.score })
    await page.goto(pathToFileURL(output).href + (gpu ? '' : '?renderer=cpu'))
    await page.waitForFunction(() => !document.querySelector('output').textContent.includes('Loading'))
    assert.equal(await page.locator('output').textContent(), '')
    assert.equal(await page.evaluate(() => window.agentic3d.renderer), gpu ? 'webgpu' : 'cpu')
    if (name === 'orchard' && process.argv.includes('--timing')) {
      const timing = await page.evaluate(async () => {
        const next = () => new Promise((resolve) => requestAnimationFrame(resolve))
        for (let i = 0; i < 8; i++) await next()
        const start = await next()
        const tick = window.agentic3d.report().ticks
        let end = start,
          count = 0
        while (end - start < 2500) {
          end = await next()
          count++
        }
        return {
          renderer: window.agentic3d.renderer,
          elapsedMs: end - start,
          callbacks: count,
          callbacksPerSecond: (count * 1000) / (end - start),
          ticks: window.agentic3d.report().ticks - tick,
        }
      })
      console.log(timing)
    }
    const result = await page.evaluate((commands) => window.agentic3d.replay(commands), inputs)
    for (const key of ['events', 'status', 'ticks', 'score', 'sensors', 'characters'])
      assert.deepEqual(result[key], expected[key], name + ' ' + key)
    for (const [body, vehicle] of Object.entries(expected.vehicles ?? {})) {
      const actual = result.vehicles[body]
      for (const key of ['throttle', 'steer', 'brake']) assert.equal(actual[key], vehicle[key])
      assert.equal(actual.wheels.length, vehicle.wheels.length)
      vehicle.wheels.forEach((wheel, i) => {
        for (const [key, value] of Object.entries(wheel)) {
          const measured = actual.wheels[i][key]
          if (typeof value === 'number') assert.ok(Math.abs(measured - value) < 1e-6, name + ' ' + key)
          else assert.equal(measured, value)
        }
      })
    }
    for (const [body, center] of Object.entries(expected.centersMm)) {
      center.forEach((v, i) => assert.ok(Math.abs(result.centersMm[body][i] - v) < 1e-6, name + ' ' + body))
    }
    await assert.rejects(
      page.evaluate(() => window.agentic3d.replay([{ x: 2, y: 0, ticks: 1 }])),
      /Expected axes/,
    )
    assert.deepEqual(await page.evaluate(() => window.agentic3d.report()), result)
    assert.equal(await page.title(), source.changes?.name ?? scene.name)
    const error = await compareFrame(page, exported.content[1].data)
    console.log(name, result.status, result.ticks, result.score, 'mean channel error', error)
    assert.ok(error < (gpu ? 5 : 0.1))
    const recording = () => page.evaluate(() => window.agentic3d.recording())
    const won = await recording()
    assert.equal(
      won.inputs.reduce((n, run) => n + run.ticks, 0),
      result.ticks,
    )
    const seek = (tick) => page.evaluate((t) => window.agentic3d.seek(t), tick)
    assert.equal((await seek(0)).ticks, 0)
    await assert.rejects(seek(result.ticks + 1), /outside recording/)
    assert.deepEqual(await seek(result.ticks), result)
    if (name === 'orchard') {
      assert.equal((await seek(142)).score, 0)
      await page.keyboard.press('Shift+BracketRight')
      assert.equal(await page.evaluate(() => window.agentic3d.report().score), 1)
      const download = page.waitForEvent('download')
      await page.keyboard.press('t')
      const prefix = read(await (await download).path())
      assert.deepEqual(prefix, { inputs: [{ x: 0, y: 1, ticks: 143 }] })
      await page.keyboard.press('p')
      await page.waitForFunction(() => window.agentic3d.report().ticks > 143)
      await page.keyboard.press('p')
      const branch = await recording()
      const ticks = branch.inputs.reduce((n, run) => n + run.ticks, 0)
      assert.equal(await page.evaluate(() => window.agentic3d.recordedTicks), ticks)
      assert.ok(ticks < result.ticks)
      const verified = JSON.parse(
        execFileSync(cli, ['replay_game', '-'], { input: JSON.stringify({ scene, ...branch }) }),
      )
      const current = await page.evaluate(() => window.agentic3d.report())
      for (const key of ['ticks', 'status', 'events', 'score']) assert.deepEqual(current[key], verified[key])
      await page.evaluate((data) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([JSON.stringify(data)], 'test.json'))
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }))
      }, won)
      await page.waitForFunction(() => window.agentic3d.report().status === 'won')
      assert.deepEqual(await recording(), won)
      await page.waitForFunction(() => !document.querySelector('aside').textContent)
    }
    if (gpu && name === 'orchard') {
      await page.evaluate(() => window.loseDevice())
      await page.waitForFunction(() => window.agentic3d.renderer === 'cpu')
      assert.deepEqual(await page.evaluate(() => window.agentic3d.report()), result)
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
      assert.ok((await compareFrame(page, exported.content[1].data)) < 0.1)
    }
    await page.keyboard.press('r')
    await page.keyboard.down('ArrowRight')
    await page.waitForFunction(() => window.agentic3d.report().ticks >= 5)
    await page.keyboard.up('ArrowRight')
    await page.keyboard.press('p')
    const snapshot = () => page.evaluate(() => window.agentic3d.report())
    const paused = await snapshot()
    assert.ok(paused.ticks < expected.ticks)
    await page.waitForTimeout(100)
    assert.deepEqual(await snapshot(), paused)
    assert.deepEqual(errors, [])
  }
  // Verify both the original failure and corrected recording in the exported game.
  for (const [name, changes, retime, selected, oldStatus] of [
    ['glide-relay', { parts: { second: { position: [32, 23, 0] } } },
      { from: 330, through: 470, press: 2, hold: 8 }, 350, 'lost'],
    ['switchline', { parts: { hazard1: { position: [0, -0.5, 4] } } }, 'turn', 70, 'lost'],
    ['prism-lock', { instances: { coral: { position: [-12, 0, 0] } } }, 'nearest', 135, 'playing'],
  ]) {
    const original = read('examples/replays/' + name + '.json')
    const recovered = call('export_game', {
      scene: read('examples/' + name + '.json'),
      changes,
      winningInputs: original.inputs,
      retime,
    })
    assert.ok(!recovered.isError, recovered.content[0].text)
    const revised = JSON.parse(recovered.content[0].text)
    assert.equal(revised.timing.selected, selected)
    await page.goto(pathToFileURL(revised.asset).href + (gpu ? '' : '?renderer=cpu'))
    await page.waitForFunction(() => window.agentic3d?.replay !== undefined)
    const play = (tape) => page.evaluate((runs) => window.agentic3d.replay(runs), tape.inputs)
    assert.equal((await play(original)).status, oldStatus)
    const fixed = await play(read(revised.replay))
    assert.equal(fixed.status, 'won')
    for (const key of ['ticks', 'status', 'score']) assert.equal(fixed[key], revised.frame[key])
    const difference = await compareFrame(page, recovered.content[1].data)
    console.log('retimed ' + name, fixed.status, fixed.ticks, 'mean channel error', difference)
    assert.ok(difference < (gpu ? 5 : 0.1))
  }
  // The gate finishes at its initial orientation, so endpoint-only tests miss the push.
  const gate = read('verification/swing-gate.json')
  gate.game.rules = [{
    on: { type: 'walkPush', entity: 'pip', source: 'gate', minDistanceMm: 80 },
    actions: [{ type: 'score', amount: 1 }],
  }]
  async function playFixture(scene, ticks = 1, status = 'won', inputs = [{ x: 0, y: 0, ticks }]) {
    const sweep = call('export_game', status === 'won' ? { scene, winningInputs: inputs } : { scene })
    assert.ok(!sweep.isError, sweep.content[0].text)
    const asset = JSON.parse(sweep.content[0].text).asset
    await page.goto(pathToFileURL(asset).href + (gpu ? '' : '?renderer=cpu'))
    await page.waitForFunction(() => window.agentic3d?.replay !== undefined)
    assert.equal(await page.evaluate(() => window.agentic3d.renderer), gpu ? 'webgpu' : 'cpu')
    const first = await page.evaluate((runs) => window.agentic3d.replay(runs), inputs)
    assert.equal(first.status, status)
    if (status === 'won') assert.equal(first.score, 1)
    return first
  }
  const throughHole = await playFixture(extrusionCatch(0), 1, 'playing')
  assert.ok(Math.abs(throughHole.centersMm.pip[2] + 20) < 1e-7)
  const onCap = await playFixture(extrusionCatch(24))
  assert.ok(Math.abs(onCap.centersMm.pip[2] - 24) < 1e-7)
  const through = await playFixture(meshCatch(1, 'box'), 1, 'playing')
  assert.ok(Math.abs(through.centersMm.pip[2] + 20) < 1e-7)
  const rebound = await playFixture(meshCatch(-50, 'sphere', 10))
  assert.ok(Math.abs(rebound.centersMm.pip[2] - 44) < 1e-7)
  const motor = read('examples/porter.json')
  const { tug, crate, deck: floor } = motor.physics.bodies
  tug.walk.motor = { massKg: 2, maxForceN: 2 }
  crate.mass = 8
  for (const body of [crate, tug, floor]) body.friction = 0
  for (const body of [crate, tug]) body.restitution = 1
  const bounce = await playFixture(motor, 91, 'playing', [
    { ticks: 50, x: 0, y: 0 },
    { ticks: 40, x: 1, y: 0 },
    { ticks: 1, x: 0, y: 0 },
  ])
  assert.ok(Math.abs(bounce.characters.tug.motorVelocityMmS[0] + 20) < 1e-8)
  assert.ok(Math.abs(bounce.centersMm.tug[0] + 27.2) < 1e-8)
  assert.ok(Math.abs(bounce.centersMm.crate[0] + 12.8) < 1e-8)
  const paddle = await playFixture(read('verification/paddle.json'), 1, 'playing')
  assert.ok(Math.abs(paddle.centersMm.pip[0] - 38) < 1e-8)
  const deck = await playFixture(turningBridge([-50, 0, 5]), 60, 'playing')
  assert.equal(deck.characters.pip.groundTriangle, 0)
  assert.ok(Math.abs(deck.centersMm.pip[1] + 50) < 1e-7)
  const fall = await playFixture(turningBridge([1, 0, 13]), 60, 'lost')
  assert.equal(fall.ticks, 19)
  const tilted = await playFixture(tiltingPlatform({ mesh: true, rise: 1, roll: true }), 1, 'playing')
  assert.ok(Math.abs(tilted.centersMm.pip[2] - landingHeight(20, 1)) < 1e-8)
  assert.equal(tilted.characters.pip.ground, 'gate')
  assert.equal(tilted.characters.pip.pushes[0].source, 'gate')
  const liftScene = diagonalLift()
  liftScene.physics.bodies.gate.contactSurface = 'mesh'
  const lift = await playFixture(liftScene)
  assert.equal(lift.characters.pip.groundTriangle, 8)
  // In tick units, solve 5 = 24t + 0.0625t².
  const rise = 24 * (1 - 10 / (24 + Math.sqrt(24 ** 2 + 4 * 0.0625 * 5)))
  const expected = [-10 + rise / 2, rise / 4, 31]
  lift.centersMm.pip.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-7))
  const push = lift.characters.pip.pushes[0]
  assert.ok(Math.abs(push.distanceMm - rise) < 1e-7)
  assert.equal(lift.characters.pip.ground, 'gate')
  gate.physics.bodies.gate.contactSurface = 'mesh'
  const first = await playFixture(gate)
  const [x, y] = first.centersMm.pip
  const slide = Math.sqrt(91) + 3 * (2 * Math.PI - Math.acos(0.3))
  assert.ok(Math.abs(x + 3) < 0.002 && Math.abs(y - slide) < 0.002)
  assert.equal(first.characters.pip.pushes[0].source, 'gate')
  console.log('swing gate slide error (mm)', Math.abs(y - slide))
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  rmSync(dir, { recursive: true, force: true })
}
