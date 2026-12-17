// From studio: node --import tsx tools/native-vehicle-parity.mjs [--sdk-only] [--solara]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recording } from '../src/game/inputs.ts'
import { replay } from '../src/game/session.ts'
import { evaluate } from '../src/scene.ts'

const sdkOnly = process.argv.includes('--sdk-only')
const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const coupe = process.argv.includes('--solara')
const scene = coupe
  ? (await import('../examples/solara.ts')).solara()
  : JSON.parse(readFileSync('examples/canal-sprint.json', 'utf8'))
const { inputs } = recording.parse(
  JSON.parse(readFileSync('examples/replays/canal-sprint.json', 'utf8')),
)
const { player } = scene.game
const braking = [inputs[0], { x: 0, y: 0, action: true, ticks: 6 }]
const cases = {
  launch: [{ ...inputs[0], ticks: 1 }],
  straight: inputs.slice(0, 1),
  right: inputs.slice(0, 2),
  bridge: inputs.slice(0, 3),
  left: inputs.slice(0, 4),
  braking,
  reverse: [...braking, { x: 0, y: -1, ticks: 24 }],
  winning: inputs,
}

// Absolute tolerances in the public report's units. Keep controls and contact IDs exact.
const tolerances = {
  centerMm: 1e-6,
  transform: 1e-6,
  compressionMm: 1e-7,
  steerDeg: 1e-8,
  rollRad: 1e-6,
  normalN: 1e-8,
  driveN: 1e-8,
  lateralN: 1e-8,
}
const peaks = {}
function measure(field, actual, expected, where) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected), where + ' must be finite')
  const error = Math.abs(actual - expected)
  if (!peaks[field] || error > peaks[field].error)
    peaks[field] = { error, tolerance: tolerances[field], where, actual, expected }
}

function compare(name, actual, expected, center) {
  for (const key of ['ticks', 'score', 'status'])
    assert.equal(actual[key], expected[key], name + '.' + key)
  const position = actual.centersMm?.[player]
  assert.equal(position?.length, 3, name + '.centersMm.' + player)
  center.forEach((value, i) => measure('centerMm', position[i], value, name + '.centerMm[' + i + ']'))

  // Replace only the measured numbers before checking the entire public object,
  // including wheel order, nullable ground IDs and any unexpected fields.
  const wheels = actual.vehicles?.[player]?.wheels
  const reference = expected.vehicles[player].wheels
  assert.equal(wheels?.length, reference.length, name + '.wheels')
  for (const [i, wheel] of reference.entries()) {
    for (const [field, value] of Object.entries(wheel)) {
      if (!Object.hasOwn(tolerances, field)) continue
      measure(field, wheels[i][field], value, name + '.wheels[' + i + '].' + field)
      wheels[i][field] = value
    }
  }
  assert.deepEqual(actual.vehicles, expected.vehicles, name + '.vehicles')
}

const home = sdkOnly ? undefined : mkdtempSync(join(tmpdir(), 'native-vehicle-'))
try {
  for (const [name, runs] of Object.entries(cases)) {
    const { inputs } = recording.parse({ inputs: runs })
    const result = await replay(evaluate(scene), inputs)
    const center = result.transforms[player].slice(12, 15)
    const vehicle = result.vehicles?.[player]
    assert.ok(vehicle, name + ' SDK vehicle missing')
    assert.equal(vehicle.wheels.length, scene.physics.bodies[player].vehicle.wheels.length)
    assert.ok(center.length === 3 && center.every(Number.isFinite))
    for (const wheel of vehicle.wheels)
      for (const field of Object.keys(tolerances))
        if (field !== 'centerMm' && field !== 'transform')
          assert.ok(Number.isFinite(wheel[field]), name + ' SDK ' + field)
    if (name === 'winning') {
      assert.equal(result.status, 'won')
      assert.equal(result.score, scene.game.goal)
    } else {
      assert.equal(
        result.ticks,
        inputs.reduce((sum, run) => sum + run.ticks, 0),
        name,
      )
    }
    const last = inputs.at(-1)
    assert.equal(vehicle.brake, last.action ? 1 : 0, name)
    assert.equal(vehicle.throttle, last.y, name)
    assert.equal(vehicle.steer, last.x, name)
    console.log('SDK', name, result.ticks, result.status, result.score, center)
    if (sdkOnly) continue
    const run = (options = {}) =>
      JSON.parse(
        execFileSync(bin, ['replay_game', '-'], {
          input: JSON.stringify({ scene, inputs, ...options }),
          env: { ...process.env, AGENTIC3D_HOME: home, PATH: '' },
        }),
      )
    compare(name, run(), result, center)
    // Compare the entire world matrix, including orientation and scale, for
    // both loft panels, all wheel roots and one attached rim per wheel.
    if (coupe) {
      const watch = [
        'part4',
        'part5',
        'part31',
        'part32',
        'part56',
        'part57',
        'part105',
        'part106',
        'part130',
        'part131',
      ]
      const trace = run({ trace: { watch, sampleTicks: [result.ticks] } })
      const last = trace.samples.at(-1)
      assert.equal(last.tick, result.ticks)
      for (const id of watch) {
        assert.equal(last.objects[id].visible, true)
        const matrix = last.objects[id].matrix
        assert.equal(matrix.length, 16)
        matrix.forEach((v, i) =>
          measure('transform', v, result.transforms[id][i], name + '.' + id + '[' + i + ']'),
        )
      }
    }
  }
} finally {
  if (home) rmSync(home, { recursive: true, force: true })
  if (Object.keys(peaks).length) console.table(peaks)
}
for (const [field, peak] of Object.entries(peaks))
  assert.ok(peak.error <= peak.tolerance, field + ' exceeded tolerance at ' + peak.where)
