// From studio, node benchmarks/exposure/native.mjs [image-directory]
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { run } from '../native-cli.mjs'
const output = process.argv[2]
if (output) mkdirSync(output, { recursive: true })
const read = (path) => JSON.parse(readFileSync(path))
const example = (name) => read(new URL('../../examples/' + name + '.json', import.meta.url))
const settings = {
  width: 384,
  height: 256,
  sampler: 'progressive',
  samples: 32,
  denoise: 'guided',
  toneMapping: 'filmic',
}
const study = {}
const options = {
  allegra: {},
  animation: { time: 1.25 },
  porter: { replay: example('replays/porter') },
}
for (const [name, pose] of Object.entries(options)) {
  const root = mkdtempSync(join(tmpdir(), 'agentic3d-meter-'))
  try {
    const home = join(root, 'original')
    const fresh = join(root, 'reopened')
    const scene = example(name)
    // Exercise the exposure override after track sampling.
    if (name === 'animation')
      scene.animation.tracks.push({
        target: 'exposure',
        keys: [
          { time: 0, value: -4 },
          { time: 4, value: -2 },
        ],
      })
    const save = (dir, scene) =>
      run(dir, 'replace', { base: 1, label: name, scene, select: [] }).revision
    const revision = save(home, scene)
    const request = { ...settings, ...pose, revision }
    const before = run(home, 'render', request)
    const result = run(home, 'render', { ...request, autoExposure: true, bundle: true })
    const dir = dirname(result.manifest)
    const manifest = read(result.manifest)
    const { metering } = manifest
    const editable = read(join(dir, 'scene.json'))
    assert.deepEqual(editable, run(home, 'inspect', { revision }).scene)
    assert.equal(manifest.request.exposure, metering.exposure)
    assert.ok(!('autoExposure' in manifest.request))
    if (pose.replay) assert.equal(before.replay.status, 'won')
    const copy = run(fresh, 'render', {
      ...manifest.request,
      revision: save(fresh, editable),
      bundle: true,
    })
    const reopened = read(copy.manifest)
    assert.deepEqual(reopened.sha256, manifest.sha256)
    for (const file of ['model.glb', 'render.png', 'scene.json']) {
      assert.ok(
        readFileSync(join(dir, file)).equals(readFileSync(join(dirname(copy.manifest), file))),
        file,
      )
    }
    if (output) {
      copyFileSync(before.png, join(output, name + '-before.png'))
      copyFileSync(join(dir, 'render.png'), join(output, name + '-metered.png'))
    }
    study[name] = { pose, ...metering, sha256: manifest.sha256 }
    if (name === 'allegra') {
      const autoExposure = { targetLuma: 185 }
      const bright = run(home, 'render', { ...request, autoExposure })
      assert.ok(bright.metering.exposure > metering.exposure)
      assert.ok(Math.abs(bright.metering.metrics.meanLuma - 185) < 3)
      study[name].bright = { autoExposure, ...bright.metering }
      if (output) copyFileSync(bright.png, join(output, 'allegra-bright.png'))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
console.log(JSON.stringify({ settings, study }, null, 2))
