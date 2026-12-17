import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { watch } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { binary, run } from '../benchmarks/native-cli.mjs'

const home = mkdtempSync(join(tmpdir(), 'agentic3d-restore-'))
process.env.AGENTIC3D_HOME = home
const client = new Client({ name: 'restore-parity', version: '1' })
const cli = (name, args = {}) => run(home, name, args)
async function mcp(name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  const message = result.content[0].text
  if (result.isError) throw Error(message)
  return JSON.parse(message)
}

const files = () => readdirSync(home, { recursive: true }).sort()
const render = { width: 96, height: 72, samples: 8, backend: 'cpu' }
const conflict = /Revision conflict/i

async function checkViewers({ revision, renderId }) {
  const { startViewer } = await import('../src/server.ts')
  const { chromium } = await import('playwright-core')
  const { server, origin } = await startViewer()
  let browser
  try {
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage()
    await page.goto(origin)
    await page.waitForFunction(() => document.querySelector('#photo')?.naturalWidth > 0, undefined, {
      timeout: 12000,
    })
    const image = await page.locator('#photo').evaluate((img) => img.currentSrc)
    assert.equal(image, origin + '/shots/' + renderId + '.png')
    assert.deepEqual(
      Buffer.from(await (await fetch(image)).arrayBuffer()),
      readFileSync(join(home, 'renders', renderId, 'render.png')),
    )
    const href = await page.locator('#saveGlb').getAttribute('href')
    assert.equal(href, '/api/model/' + revision + '/' + renderId + '.glb')
    const model = await fetch(origin + href)
    assert.equal(model.status, 200)
    assert.equal(
      Buffer.from(await model.arrayBuffer())
        .subarray(0, 4)
        .toString(),
      'glTF',
    )
    console.log('Chrome displayed the restored render and served a GLB')
  } finally {
    await browser?.close()
    server.close()
  }
  const desktop = spawnSync(process.execPath, ['tools/desktop-test.mjs'], {
    stdio: 'inherit',
    timeout: 60000,
  })
  assert.equal(desktop.status, 0)
}

async function exercise(sdk, carriage) {
  const hosts = [cli, mcp, sdk]
  const history = []
  const scenes = new Map()

  async function verify() {
    const revision = history[0].revision
    for (const call of hosts) {
      const head = await call('inspect', {})
      assert.equal(head.revision, revision)
      assert.deepEqual(head.scene, scenes.get(revision))
      // node:sqlite returns rows with null prototypes.
      assert.deepEqual(
        (await call('history', {})).map((row) => ({ ...row })),
        history,
      )
    }
  }

  async function record(label, scene) {
    const [row] = cli('history')
    assert.equal(row.revision, history.length + 1)
    assert.equal(row.label, label)
    history.unshift(row)
    scenes.set(row.revision, scene)
    await verify()
  }

  async function write(call, tool, args, expected) {
    const saved = await call(tool, { base: history.length, ...args })
    assert.equal(saved.revision, history.length + 1)
    assert.deepEqual(saved.scene, expected)
    await record(args.label, expected)
  }

  async function stale(call, args) {
    const before = files()
    if (call === cli) {
      // Capture the expected stderr instead of printing it on a successful run.
      const result = spawnSync(binary, ['restore', '-'], {
        input: JSON.stringify(args),
        encoding: 'utf8',
      })
      assert.equal(result.status, 1)
      assert.match(result.stderr, conflict)
    } else {
      await assert.rejects(call('restore', args), conflict)
    }
    assert.deepEqual(files(), before)
    await verify()
  }

  const initial = await sdk('inspect', {})
  await record('Initial scene', initial.scene)
  await write(cli, 'replace', { label: 'Carriage', scene: carriage }, carriage)

  const paint = structuredClone(carriage)
  paint.materials.blue.color = '#215632'
  paint.exposure = 1
  await write(
    sdk,
    'edit',
    {
      label: 'Green enamel',
      changes: { materials: { blue: { color: paint.materials.blue.color } }, exposure: 1 },
    },
    paint,
  )
  await stale(mcp, { base: 2, revision: 1, label: 'Stale delivery', deliver: render })

  const moved = structuredClone(paint)
  moved.camera.eye = [60, -100, 65]
  moved.name = 'Green carriage'
  await write(
    mcp,
    'edit',
    {
      label: 'Reframe',
      changes: { camera: { eye: moved.camera.eye }, name: moved.name },
    },
    moved,
  )
  await stale(sdk, { base: 3, revision: 2, label: 'Stale SDK', only: ['/exposure'] })

  const partial = structuredClone(moved)
  partial.camera.eye[0] = carriage.camera.eye[0]
  partial.materials.blue.color = carriage.materials.blue.color
  const only = ['/camera/eye/0', '/materials/blue/color']
  await write(cli, 'restore', { label: 'Reset X and paint', revision: 2, only }, partial)
  const kept = structuredClone(carriage)
  kept.camera.eye[1] = moved.camera.eye[1]
  kept.name = moved.name
  const keep = ['/camera/eye/1', '/name']
  await write(sdk, 'restore', { label: 'Keep Y and title', revision: 2, keep }, kept)
  await stale(cli, { base: 5, revision: 2, label: 'Stale CLI', keep, deliver: render })
  await write(
    mcp,
    'restore',
    { label: 'Restore framing, retain X and paint', revision: 4, keep: only },
    partial,
  )

  const preview = await mcp('render', {
    ...render,
    revision: 6,
    changes: { exposure: -1 },
    inline: false,
  })
  assert.equal(preview.revision, 6)
  assert.equal(readFileSync(preview.png).subarray(1, 4).toString(), 'PNG')
  await verify()
  for (const call of hosts) {
    const shots = await call('renders', { revision: 6, includeScene: true })
    assert.equal(shots.length, 1)
    assert.equal(shots[0].id, preview.renderId)
    assert.deepEqual(shots[0].scene, { ...kept, exposure: -1 })
    assert.deepEqual(await call('renders', { revision: 7 }), [])
  }

  const winner = await overlap(sdk, history.length)
  await record(winner.label, winner.renderId ? carriage : { ...partial, exposure: 2 })
  const undo = cli('restore', { base: 8, label: 'Undo winning write', revision: 7, deliver: render })
  assert.equal(undo.revision, 9)
  assert.ok(undo.renderId)
  await record('Undo winning write', partial)
  for (const receipt of [winner, undo]) {
    const { revision, renderId } = receipt
    for (const call of hosts) {
      const shots = await call('renders', { revision })
      assert.deepEqual(
        shots.map((shot) => shot.id),
        renderId ? [renderId] : [],
      )
    }
    if (renderId) {
      const source = join(home, 'renders', renderId, 'scene.json')
      assert.deepEqual(JSON.parse(readFileSync(source)), scenes.get(revision))
    }
  }
  assert.deepEqual(
    readdirSync(join(home, 'renders')).sort(),
    [preview.renderId, winner.renderId, undo.renderId].filter(Boolean).sort(),
  )
  for (const [revision, expected] of scenes) {
    for (const call of hosts) {
      const saved = await call('inspect', { revision })
      assert.equal(saved.revision, revision)
      assert.deepEqual(saved.scene, expected)
    }
  }
  if (process.argv.includes('--viewers')) {
    await checkViewers(undo)
    await verify()
  }
  console.log(
    `Restore parity passed across CLI, MCP and SDK (${history.length} revisions, ${winner.label})`,
  )
}

// Reserve the SQLite writer slot until the native save has passed its base check
// and staged a delivery. Release it and let both conditional inserts compete.
async function overlap(sdk, base) {
  const before = files()
  const renders = join(home, 'renders')
  const lock = new DatabaseSync(join(home, 'studio.sqlite'))
  let native
  const controller = new AbortController()
  try {
    lock.exec('BEGIN IMMEDIATE')
    const events = watch(renders, { signal: controller.signal })
    const staged = (async () => {
      for await (const _ of events) {
        if (readdirSync(renders).some((id) => id.startsWith(`r${base + 1}-save-`))) return
      }
      assert.fail('Render watcher closed before staging')
    })()
    native = mcp('restore', { base, revision: 2, label: 'Native save', deliver: render })
    await Promise.race([staged, native.then(() => assert.fail('Save bypassed lock'))])
  } finally {
    controller.abort()
    lock.close()
  }
  const [save, edit] = await Promise.allSettled([
    native,
    sdk('edit', { base, label: 'SDK edit', changes: { exposure: 2 } }),
  ])
  if (edit.status === 'fulfilled') {
    assert.equal(save.status, 'rejected')
    assert.match(save.reason.message, conflict)
    assert.deepEqual(files(), before)
    assert.equal(edit.value.revision, base + 1)
    return { label: 'SDK edit', revision: edit.value.revision }
  }
  assert.match(edit.reason.message, conflict)
  if (save.status === 'rejected') throw save.reason
  assert.equal(save.value.revision, base + 1)
  assert.ok(save.value.renderId)
  return { label: 'Native save', revision: save.value.revision, renderId: save.value.renderId }
}

let studio
try {
  const { openStudio, evaluate } = await import('../src/sdk.ts')
  studio = openStudio()
  await client.connect(new StdioClientTransport({ command: binary, args: ['mcp'], env: process.env }))
  const example = JSON.parse(readFileSync(new URL('../examples/carriage.json', import.meta.url)))
  await exercise(studio.call, evaluate(example).scene)
} finally {
  await client.close()
  studio?.close()
  rmSync(home, { recursive: true, force: true })
}
