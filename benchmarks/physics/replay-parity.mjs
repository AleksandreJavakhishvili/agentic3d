// Compare the production game host at every tick against a trusted checkout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evaluate } from '../../src/scene.ts'
import { inputTicks } from '../../src/game/inputs.ts'
import { createSession } from '../../src/game/session.ts'

const [, , baseline, ...args] = process.argv
const predicted = args.includes('--predict')
const examples = args.filter((arg) => arg !== '--predict')
if (!baseline) throw Error('Pass a trusted studio checkout and optional example names')
const previous = await import(pathToFileURL(resolve(baseline, 'src/game/session.ts')).href)
const load = (name) =>
  JSON.parse(readFileSync(new URL('../../examples/' + name + '.json', import.meta.url), 'utf8'))
const defaults = predicted
  ? ['return-trip', 'dial-catch']
  : ['return-trip', 'dial-catch', 'orbit-arcade']
for (const name of examples.length ? examples : defaults) {
  for (const prediction of predicted ? [true, 'exponential', 'sustained'] : [undefined]) {
    const scene = load(name)
    if (prediction) {
      const drives = Object.values(scene.physics.joints ?? {}).filter(
        (j) => j.motor && 'velocity' in j.motor,
      )
      assert.ok(drives.length, name + ' has no velocity motor to predict')
      for (const { motor } of drives) motor.predictTravel = prediction
    }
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
        console.log(JSON.stringify({ name, prediction, ...b.outcome() }))
      } finally {
        b.free()
      }
    } finally {
      a.free()
    }
  }
}
