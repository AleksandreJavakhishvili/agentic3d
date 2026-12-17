import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { usage } from '../../tools/agent-cost.mjs'
import * as lamp from './setup.mjs'
import * as pendant from '../combine/setup.mjs'
import { run } from '../native-cli.mjs'
const hash = (data) => createHash('sha256').update(data).digest('hex')
const temp = mkdtempSync(join(tmpdir(), 'verify-scale-'))
const args = process.argv.slice(2)
const combine = args[0] === '--combine'
if (combine) args.shift()
const { scene, settings } = combine ? pendant : lamp
const options = {
  ...settings,
  width: settings.width * 2,
  height: settings.height * 2,
  samples: combine ? 16 : 32,
}
try {
  const expected = structuredClone(scene)
  if (!combine) expected.materials.shell.color = lamp.teal
  let reference = run(temp, 'replace', {
    base: 1,
    label: 'Reference',
    scene: expected,
    ...(combine ? {} : { deliver: options }),
  })
  if (combine) {
    const { lights, environment } = pendant.sunset
    reference = run(temp, 'edit', {
      base: 2,
      label: 'Combined',
      changes: { ...pendant.amethyst, lights, environment },
      deliver: options,
    })
  }
  const canonical = run(temp, 'inspect', {}).scene
  const hashes = JSON.parse(readFileSync(reference.manifest)).sha256
  assert(args.length > 0 && args.length % 8 === 0)
  const rows = []
  while (args.length) {
    const feature = combine ? 'take' : 'scale'
    const build = [1, 2].includes(rows.length % 4) ? feature : 'prior'
    const [home, log] = args.splice(0, 2)
    const calls = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
    const events = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
    const images = events
      .filter((e) => e.type === 'response_item' && Array.isArray(e.payload.output))
      .flatMap((e) =>
        e.payload.output
          .filter((i) => i.type === 'input_image')
          .map((i) => hash(Buffer.from(i.image_url.split(',')[1], 'base64'))),
      )
    const data = await usage(log, { timing: true, reasoning: true })
    const row = {
      build,
      round: 1 + Math.floor(rows.length / 4),
      ...data,
      invocations: calls.length,
      errors: calls.filter((c) => !c.endsWith(' 0')).length,
      [combine ? 'usedTake' : 'usedScale']: events.some(
        (e) =>
          e.type === 'response_item' &&
          ['custom_tool_call', 'function_call'].includes(e.payload.type) &&
          JSON.stringify(e.payload).includes(feature),
      ),
      passed: false,
    }
    rows.push(row)
    const renders = join(home, 'renders')
    const dirs = readdirSync(renders)
    const reviewed = dirs
      .filter((d) => d.startsWith('r2-'))
      .filter((d) => {
        const shot = JSON.parse(readFileSync(join(renders, d, 'shot.json')))
        return combine
          ? ['Amethyst', 'Sunset'].includes(shot.label)
          : shot.scene.materials.shell.color === lamp.teal
      })
    assert.equal(reviewed.length, combine ? 2 : 1)
    for (const d of reviewed) assert(images.includes(hash(readFileSync(join(renders, d, 'render.png')))))
    assert(images.includes(hashes['render.png']))
    const final = dirs.filter((d) => d.startsWith('r3-save-'))
    assert.equal(final.length, 1)
    const dir = join(renders, final[0])
    const manifest = JSON.parse(readFileSync(join(dir, 'delivery.json')))
    for (const [k, v] of Object.entries(options)) assert.equal(manifest.request[k], v)
    for (const [file, digest] of Object.entries(hashes)) {
      assert.equal(manifest.sha256[file], digest)
      assert.equal(hash(readFileSync(join(dir, file))), digest)
    }
    const current = run(home, 'inspect', {})
    assert.equal(current.revision, 3)
    assert.deepEqual(current.scene, canonical)
    row.passed = calls.length <= 10 && data.elapsedMs <= 180000
  }
  console.log(JSON.stringify({ hashes, rows }, null, 2))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
