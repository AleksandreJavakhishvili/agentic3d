import { original, qualified } from './fixture.mjs'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { usage } from '../../tools/agent-cost.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { run } from '../native-cli.mjs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const read = (p) => readFileSync(p, 'utf8')
const rows = []
for (const { home, log, split, build } of JSON.parse(read(process.argv[2]))) {
  const metrics = await usage(log, { expectedTurns: 2, timing: true, perTurn: true, reasoning: true })
  const commands = read(join(home, 'calls')).trim().split('\n')
  const failures = []
  const row = { build, ...metrics, commands, split, failures, artifacts: [] }
  rows.push(row)
  if (split > 8 || commands.length - split > 6) failures.push('calls')
  if (metrics.turnMs[0] > 120000 || metrics.turnMs[1] > 90000) failures.push('time')
  const seen = read(log)
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s).payload.output)
    .filter(Array.isArray)
    .flat()
    .filter((v) => v.type === 'input_image')
    .map((v) => sha(Buffer.from(v.image_url.split(',')[1], 'base64')))
  const temp = mkdtempSync(join(tmpdir(), 'verify-paths-'))
  try {
    assert.equal(read(join(home, 'draft.json')), JSON.stringify(qualified))
    copyFileSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
    const reference = structuredClone(original)
    reference.materials.Lacquer.color = '#264ac2'
    for (const revision of [3, 4]) {
      if (revision === 4) reference.materials.Mint.color = '#ffcf52'
      const root = join(home, 'renders')
      const dirs = readdirSync(root).filter((f) => f.startsWith('r' + revision + '-save-'))
      assert.equal(dirs.length, 1)
      const dir = join(root, dirs[0])
      const manifest = JSON.parse(read(join(dir, 'delivery.json')))
      const deliver = { width: 256, height: 256, samples: 8, sampler: 'paired', denoise: 'smooth' }
      for (const [key, v] of Object.entries(deliver)) assert.equal(manifest.request[key], v)
      assert.equal(manifest.revision, revision)
      const saved = run(temp, 'inspect', { revision }).scene
      assert.deepEqual(saved, JSON.parse(read(join(dir, 'scene.json'))))
      const replay = run(temp, 'replace', {
        base: revision + 1,
        scene: reference,
        label: 'Reference',
        deliver,
      })
      assert.deepEqual(saved, run(temp, 'inspect', {}).scene)
      for (const file of ['render.png', 'model.glb', 'scene.json']) {
        const hash = sha(readFileSync(join(dir, file)))
        assert.equal(hash, manifest.sha256[file])
        if (file !== 'scene.json')
          assert.equal(hash, sha(readFileSync(join(dirname(replay.manifest), file))))
      }
      await loadGlb(join(dir, 'model.glb'))
      if (!seen.includes(manifest.sha256['render.png'])) failures.push('inspection ' + revision)
      row.artifacts.push(manifest.sha256)
    }
    run(temp, 'restore', { base: 6, revision: 3, label: 'Undo' })
    assert.deepEqual(run(temp, 'inspect', {}).scene, run(temp, 'inspect', { revision: 3 }).scene)
  } catch (e) {
    failures.push('verification')
    console.error(build, e.message.slice(0, 240))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
console.log(JSON.stringify(rows, null, 2))
