import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { usage } from '../tools/agent-cost.mjs'
import { loadGlb } from '../tools/load-verified-glb.mjs'
import { replayRun as run } from './native-cli.mjs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const read = (p) => readFileSync(p, 'utf8')
export async function auditSessions({ first, deliver, limits, reference, verify }) {
  const rows = []
  for (const { home, log, split, build } of JSON.parse(read(process.argv[2]))) {
    const metrics = await usage(log, { expectedTurns: 2, timing: true, perTurn: true, reasoning: true })
    const commands = read(join(home, 'calls')).trim().split('\n')
    const failures = []
    const row = { build, ...metrics, commands, split, failures, artifacts: [] }
    rows.push(row)
    if (split > limits.calls || commands.length - split > 6) failures.push('calls')
    if (metrics.turnMs[0] > limits.firstMs || metrics.turnMs[1] > limits.nextMs) failures.push('time')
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
      copyFileSync(join(home, 'studio.sqlite'), join(temp, 'studio.sqlite'))
      for (const revision of [first, first + 1]) {
        const root = join(home, 'renders')
        const dirs = readdirSync(root).filter((f) => f.startsWith('r' + revision + '-save-'))
        assert.equal(dirs.length, 1)
        const dir = join(root, dirs[0])
        const manifest = JSON.parse(read(join(dir, 'delivery.json')))
        for (const [key, v] of Object.entries(deliver)) assert.equal(manifest.request[key], v)
        assert.equal(manifest.revision, revision)
        const saved = run(temp, 'inspect', { revision }).scene
        assert.deepEqual(saved, JSON.parse(read(join(dir, 'scene.json'))))
        const replay = run(temp, 'replace', {
          base: revision + 1,
          scene: reference ? reference(home, revision) : saved,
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
        const model = await loadGlb(join(dir, 'model.glb'))
        verify?.({ row, saved, dir, model, revision, index: rows.length })
        if (!seen.includes(manifest.sha256['render.png'])) failures.push('inspection ' + revision)
        row.artifacts.push(manifest.sha256)
      }
      run(temp, 'restore', { base: first + 3, revision: first, label: 'Undo' })
      assert.deepEqual(run(temp, 'inspect', {}).scene, run(temp, 'inspect', { revision: first }).scene)
    } catch (e) {
      failures.push('verification')
      console.error(build, e.message.slice(0, 240))
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  console.log(JSON.stringify(rows, null, 2))
}
