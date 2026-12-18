// Recreate the timed Agentic3D exports from the saved editable sources.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { replayRun as run, replayBinary as binary } from './native-cli.mjs'
import { createHash } from 'node:crypto'
export function replay(root, denoise, engine = 'agentic3d') {
  const trials = JSON.parse(readFileSync(new URL('results.json', root))).filter(
    (r) => r.engine === engine,
  )
  for (const [index, trial] of trials.entries()) {
    const home = mkdtempSync(join(tmpdir(), 'delivery-replay-'))
    try {
      let base = 1,
        initial
      for (const stage of ['first', 'revised']) {
        const raw = readFileSync(
          new URL('./' + engine + '-' + (index + 1) + '/' + stage + '.json', root),
          'utf8',
        )
        const scene = JSON.parse(raw)
        if (initial) {
          for (const key of ['camera', 'lights', 'environment', 'exposure'])
            assert.deepEqual(scene[key], initial[key])
        } else initial = scene
        // Re-serializing in JS changes signed zero in the source transforms.
        const request = {
          base: base++,
          label: stage,
          deliver: { width: 512, height: 512, samples: 32, sampler: 'paired', denoise },
        }
        const receipt = JSON.parse(
          execFileSync(binary, ['replace', '-'], {
            env: { ...process.env, AGENTIC3D_HOME: home },
            input: JSON.stringify(request).slice(0, -1) + ',"scene":' + raw + '}',
          }),
        )
        for (const [name, key] of [
          ['render.png', 'png'],
          ['model.glb', 'glb'],
        ]) {
          const bytes = readFileSync(join(dirname(receipt.manifest), name))
          assert.equal(createHash('sha256').update(bytes).digest('hex'), trial[stage][key])
        }
      }
      run(home, 'restore', { base: 3, revision: 2, label: 'Undo' })
      assert.deepEqual(run(home, 'inspect', {}).scene, run(home, 'inspect', { revision: 2 }).scene)
      console.log(index + 1, 'replayed both stages and restored initial scene')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
}
