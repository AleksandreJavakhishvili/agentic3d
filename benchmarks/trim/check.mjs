import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { readFileSync, readdirSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Vector3 } from 'three'
import { PNG } from 'pngjs'
import { usage } from '../../tools/agent-cost.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { checkShell } from '../check-shell.mjs'
import { run } from '../native-cli.mjs'

const sha = (data) => createHash('sha256').update(data).digest('hex')
const read = (file) => readFileSync(file, 'utf8')
function measure(mesh, helmet) {
  checkShell(mesh)
  const pos = mesh.geometry.attributes.position
  const inverse = helmet.matrix.clone().invert()
  const xs = [],
    radial = [],
    ends = [false, false]
  // Transform exported vertices back to the helmet's millimetre coordinates.
  // Half-depth 29, half-height 31 and radius 17 put bend centres at (±12,14).
  for (let i = 0; i < pos.count; i++) {
    const { x, y, z } = new Vector3()
      .fromBufferAttribute(pos, i)
      .applyMatrix4(mesh.matrix)
      .applyMatrix4(inverse)
      .multiply(helmet.scale)
    xs.push(x)
    const d = Math.hypot(Math.max(0, Math.abs(y) - 12), z - 14)
    radial.push(d - 17)
    if (Math.abs(z - 14) < 0.02 && Math.abs(Math.abs(y) - 29) < 0.22) ends[Number(y > 0)] = true
  }
  const lo = Math.min(...xs),
    hi = Math.max(...xs)
  const round = (v) => Math.round(v * 1000) / 1000
  return {
    center: round((lo + hi) / 2),
    width: round(hi - lo),
    inner: round(Math.min(...radial)),
    outer: round(Math.max(...radial)),
    ends,
  }
}

async function check(home, log) {
  const session = await usage(log, { timing: true, reasoning: true })
  const calls = read(join(home, 'calls')).trim().split('\n')
  const events = read(log)
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const maxGapMs = events
    .slice(1)
    .reduce((max, e, i) => Math.max(max, Date.parse(e.timestamp) - Date.parse(events[i].timestamp)), 0)
  const row = { ...session, maxGapMs, commands: calls, failures: [] }
  const require = (ok, reason) => {
    if (!ok) row.failures.push(reason)
  }
  require(calls.length <= 12, 'calls')
  require(session.elapsedMs <= 180000, 'time')
  try {
    const initial = run(home, 'inspect', { revision: 2 }).scene
    const { scene, revision } = run(home, 'inspect', {})
    require(revision === 3, 'revision')
    const ids = Object.keys(scene.parts).filter((k) => !Object.hasOwn(initial.parts, k))
    row.added = ids.length
    const copy = structuredClone(scene)
    for (const id of ids) delete copy.parts[id]
    for (const k of ['assets', 'shapes']) {
      for (const id of Object.keys(copy[k] ?? {}))
        if (!Object.hasOwn(initial[k] ?? {}, id)) delete copy[k][id]
      if (!initial[k] && !Object.keys(copy[k] ?? {}).length) delete copy[k]
    }
    require(isDeepStrictEqual(copy, initial), 'original changed')
    require(ids.length === 2 &&
      ids.every((k) => scene.parts[k].material === 'porcelain'), 'two porcelain parts')
    const root = join(home, 'renders')
    const dirs = readdirSync(root).map((f) => join(root, f))
    const dir = dirs.find((d) => {
      try {
        return JSON.parse(read(join(d, 'delivery.json'))).revision === 3
      } catch {
        return false
      }
    })
    assert(dir, 'Missing revision bundle')
    const manifest = JSON.parse(read(join(dir, 'delivery.json')))
    require(manifest.request.samples === 16, 'sample count')
    row.wraps = ids.filter(
      (id) => scene.shapes?.[id]?.kind === 'extrude' && scene.parts[id].parent === 'Helmet',
    ).length
    for (const name of ['render.png', 'scene.json', 'model.glb'])
      require(sha(readFileSync(join(dir, name))) === manifest.sha256[name], name)
    require(isDeepStrictEqual(scene, JSON.parse(read(join(dir, 'scene.json')))), 'scene mismatch')
    const png = PNG.sync.read(readFileSync(join(dir, 'render.png')))
    require(png.width === 384 && png.height === 384 && new Set(png.data).size > 16, 'render size')
    const seen = events
      .map((e) => e.payload.output)
      .filter(Array.isArray)
      .flat()
      .some(
        (item) =>
          item.type === 'input_image' &&
          sha(Buffer.from(item.image_url.split(',')[1], 'base64')) === manifest.sha256['render.png'],
      )
    require(seen, 'inspection')
    const { scene: model } = await loadGlb(join(dir, 'model.glb'))
    row.profiles = ids
      .map((id) => measure(model.getObjectByName(id), model.getObjectByName('Helmet')))
      .sort((a, b) => a.center - b.center)
    for (const [i, p] of row.profiles.entries()) {
      require(Math.abs(p.center - [-5, 5][i]) < 0.02 &&
        Math.abs(p.width - 3) < 0.02 &&
        Math.abs(p.inner + 0.2) < 0.02 &&
        Math.abs(p.outer - 0.2) < 0.02 &&
        p.ends.every(Boolean), 'profile')
    }
    row.png = manifest.sha256['render.png']
    row.glb = manifest.sha256['model.glb']
    const temp = mkdtempSync(join(tmpdir(), 'trim-replay-'))
    try {
      cpSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
      const replay = run(temp, 'render', { revision: 3, settingsFrom: 3 })
      require(sha(readFileSync(join(replay.manifest, '..', 'render.png'))) === row.png, 'PNG replay')
      require(sha(readFileSync(run(temp, 'export_glb', { revision: 3 }).asset)) ===
        row.glb, 'GLB replay')
      require(isDeepStrictEqual(
        run(temp, 'restore', { base: 3, revision: 2, label: 'Undo' }).scene,
        initial,
      ), 'undo')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  } catch (e) {
    row.failures.push(e.message.split('\n')[0].slice(0, 80))
  }
  return row
}
const args = process.argv.slice(2)
assert.equal(args.length, 8)
const rows = []
for (const build of ['prior', 'candidate', 'candidate', 'prior']) {
  rows.push({ build, ...(await check(...args.splice(0, 2))) })
}
console.log(JSON.stringify(rows, null, 2))
