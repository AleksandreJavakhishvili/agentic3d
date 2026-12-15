// Compare the production game host at every tick against a trusted checkout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evaluate } from '../../src/scene.ts'
import { inputTicks } from '../../src/game/inputs.ts'
import { createSession } from '../../src/game/session.ts'

const [, , baseline, ...examples] = process.argv
if (!baseline) throw Error('Pass a trusted studio checkout and optional example names')
const previous = await import(pathToFileURL(resolve(baseline, 'src/game/session.ts')).href)
const load = (name) =>
  JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url), 'utf8'))
for (const name of examples.length ? examples : ['return-trip', 'dial-catch', 'orbit-arcade']) {
  const scene = load(name)
  scene.physics.backend = 'native'
  const inputs = load('replays/' + name).inputs
  const a = await previous.createSession(evaluate(structuredClone(scene)))
  try {
    const b = await createSession(evaluate(scene))
    try {
      assert.deepEqual(b.snapshot(), a.snapshot())
      for (const input of inputTicks(inputs)) {
        a.step(input)
        b.step(input)
        assert.deepEqual(b.snapshot(), a.snapshot())
        if (b.finished) break
      }
      console.log(JSON.stringify({ name, ...b.outcome() }))
    } finally {
      b.free()
    }
  } finally {
    a.free()
  }
}
