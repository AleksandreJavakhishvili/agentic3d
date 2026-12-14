// Exercise the public studio commands in a temporary workspace.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import game from '../../examples/dial-catch.json' with { type: 'json' }
import demo from '../../examples/replays/dial-catch.json' with { type: 'json' }

const home = mkdtempSync(join(tmpdir(), 'agentic3d-motor-'))
process.env.AGENTIC3D_HOME = home
try {
  const { openStudio } = await import('../../src/sdk.ts')
  const studio = openStudio()
  try {
    for (const substeps of [1, 2, 4, 8]) {
      const scene = { ...game, physics: { ...game.physics, backend: 'native', substeps } }
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        scene,
        label: 'Dial Catch ' + substeps,
      })
      const trace = await studio.call('trace_game', { revision, ...demo, energy: true, stride: 1 })
      const last = trace.samples.at(-1)
      assert.equal(last.status, 'won')
      assert.equal(last.tick, 170)
      assert.equal(last.energy.samples, last.tick * substeps)
      const { motorWorkJ, residualJ, peakGain, peakRise, motors } = last.energy
      console.log(
        JSON.stringify({ substeps, tick: last.tick, motorWorkJ, residualJ, peakGain, peakRise, motors }),
      )
      assert.ok(peakGain.valueJ < 5e-8)
      assert.ok(Math.abs(residualJ) < 2e-8)
      assert.ok(motors.slide.deliveredJ > 0 && motors.sweep.deliveredJ > 0)
    }
  } finally {
    studio.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
