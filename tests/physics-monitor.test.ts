import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { openStudio, sceneSchema } from '../src/sdk.js'

const observe = ['marble']
const inputs = [{ x: 0, y: 0, ticks: 60 }]
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' sampled simulation and game agree with every contact tick and motion peak',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const scene = sceneSchema.parse({
        ...example,
        physics: { ...example.physics, backend },
        game: {
          mode: 'sandbox',
          player: 'marble',
          instructions: 'Watch the bounce',
          goal: 1,
          entities: {},
          rules: [],
        },
      })
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: backend,
        scene,
      })
      const args = { revision, steps: 60, observe, stride: 60 }
      const dense = await studio.call('simulate', { ...args, stride: 1 })
      const sparse = await studio.call('simulate', args)
      assert.deepEqual(sparse.frames, [dense.frames[0], dense.frames[60]])
      assert.deepEqual(sparse.peaks, dense.peaks)
      const speeds = dense.frames.map((f) => Math.hypot(...f.motion!.marble.velocityMmS))
      const max = Math.max(...speeds)
      assert.deepEqual(sparse.peaks!.marble.speedMmS, { value: max, tick: speeds.indexOf(max) })
      const hits = dense.frames.map((f) =>
        f.contacts.some((pair) => pair.includes('tray') && pair.includes('marble')),
      )
      const begin = hits.indexOf(true)
      const end = hits.indexOf(false, begin)
      assert.ok(begin > 0 && end > begin && end < 60)
      for (const phase of ['begin', 'end'] as const) {
        const stop = { kind: 'contact' as const, pair: ['tray', 'marble'] as [string, string], phase }
        const tick = phase === 'begin' ? begin : end
        const result = await studio.call('simulate', { ...args, stop, profile: true })
        assert.deepEqual(result.breakpoint, { ...stop, tick })
        assert.deepEqual(result.frames, [dense.frames[0], dense.frames[tick]])
        assert.equal(result.profile!.ticksWithContacts, hits.slice(0, tick + 1).filter(Boolean).length)
        const trace = await studio.call('trace_game', { revision, inputs, stride: 60, observe, stop })
        assert.deepEqual(trace.breakpoint, result.breakpoint)
        assert.deepEqual(trace.peaks, result.peaks)
        assert.deepEqual(trace.samples.at(-1)!.motion, result.frames.at(-1)!.motion)
      }
      const stop = { kind: 'physics', entity: 'marble', metric: 'speedMmS', atLeast: 500 } as const
      const reached = await studio.call('simulate', { ...args, observe: undefined, stop })
      const tick = speeds.findIndex((v) => v >= 500)
      assert.deepEqual(reached.breakpoint, { ...stop, tick, value: speeds[tick] })
      assert.deepEqual(reached.frames.at(-1), dense.frames[tick])
      const miss = await studio.call('simulate', { ...args, stop: { ...stop, atLeast: 1e6 } })
      assert.equal(miss.breakpoint, null)
      assert.deepEqual(miss.frames, sparse.frames)
      const initial = await studio.call('simulate', { ...args, steps: 0, stop: { ...stop, atLeast: 1 } })
      assert.equal(initial.breakpoint, null)
      assert.equal(initial.peaks!.marble.speedMmS.tick, 0)
      for (const pair of [
        ['marble', 'marble'],
        ['marble', 'missing'],
      ] as [string, string][]) {
        const invalid = { kind: 'contact', phase: 'end', pair } as const
        await assert.rejects(
          studio.call('simulate', { ...args, stop: invalid }),
          /distinct|Unknown physics body/,
        )
        await assert.rejects(
          studio.call('trace_game', { revision, inputs, stop: invalid }),
          /distinct|Unknown physics body/,
        )
      }
      assert.equal((await studio.call('inspect', {})).revision, revision)
    },
  )
}
