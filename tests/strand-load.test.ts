import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { brushScene } from '../examples/brush.js'
import { evaluate, openPhysics } from '../src/sdk.js'

function fixture(
  backend: 'native' | 'rapier',
  mode: 'fall' | 'side' | 'fixed' | 'axial',
  offset = 0,
  substeps = 1,
  masses = [1],
  rotationAxis?: string,
  x = 0,
) {
  const scene = brushScene(backend)
  delete scene.animation
  const fibers = Object.fromEntries(
    masses.map((relativeMass, i) => [
      'pile' + i,
      {
        ...scene.fibers!.pile,
        source: 'carriage',
        count: 1,
        dynamics: { frequencyHz: 12, damping: 12, relativeMass },
      },
    ]),
  )
  const f = evaluate({
    ...scene,
    fibers,
    physics: {
      backend,
      substeps,
      strandNodeMassKg: 1,
      gravity: mode === 'side' ? [-9810, 0, 0] : mode === 'axial' ? [0, 0, 0] : [0, 0, -9810],
      bodies: {
        carriage: {
          type: mode === 'fixed' ? 'fixed' : 'dynamic',
          shape: 'box',
          ...(rotationAxis ? { rotationAxis } : {}),
        },
      },
    },
  })
  // Straight links make the axial velocity constraint exact. The test
  // deliberately uses nodes as heavy as the box to expose explicit lag.
  function ring(z: number) {
    return [x + 1, offset, z, x - 0.5, offset + 1, z, x - 0.5, offset - 1, z]
  }
  for (const name of Object.keys(fibers))
    f.model.meshes[f.model.objects[name].mesh].positions = [...ring(0), ...ring(5), x, offset, 10]
  return openPhysics(f)
}

for (const backend of ['native', 'rapier'] as const) {
  test(
    backend + ' a fixed carrier measures weight and moment while free fall is unloaded',
    async (t) => {
      const support = await fixture(backend, 'fixed', 2, 4)
      const fall = await fixture(backend, 'fall', 2, 4)
      t.after(() => {
        support.free()
        fall.free()
      })
      for (let i = 1; i <= 120; i++) {
        support.step()
        fall.step()
        const { newtons, torqueNmm } = support.strandState().pile0.attachmentLoad!
        assert.ok(Math.abs(newtons[2] + 19.62) < 1e-7)
        assert.ok(Math.abs(torqueNmm[0] + 39.24) < 1e-7)
        assert.ok(Math.abs(fall.strandState().pile0.attachmentLoad!.newtons[2]) < 1e-5)
        assert.ok(Math.abs(fall.motion('carriage').velocityMmS[2] + (9810 * i) / 120) < 0.01)
      }
    },
  )
  test(backend + ' free fall across the strand axis causes no bending or spin', async (t) => {
    const w = await fixture(backend, 'side', 0, 2)
    t.after(() => w.free())
    for (let i = 1; i <= 120; i++) {
      w.step()
      const { maxTipDisplacementMm, attachmentLoad } = w.strandState().pile0
      assert.ok(maxTipDisplacementMm < 0.0001)
      assert.ok(Math.abs(attachmentLoad!.newtons[0]) < 0.001)
      assert.ok(Math.abs(w.motion('carriage').spinRadS[1]) < 0.001)
    }
  })
  test(backend + ' simultaneous loads share the impulse across multiple heavy layers', async (t) => {
    for (const substeps of [1, 4]) {
      const w = await fixture(backend, 'axial', 0, substeps, [1, 2])
      t.after(() => w.free())
      w.impulse('carriage', [0, 0, 700])
      w.step()
      assert.ok(Math.abs(w.motion('carriage').velocityMmS[2] - 100) < 0.001)
      const { pile0, pile1 } = w.strandState()
      assert.ok(Math.abs(pile0.attachmentLoad!.newtons[2] + 24) < 0.001)
      assert.ok(Math.abs(pile1.attachmentLoad!.newtons[2] + 48) < 0.001)
      for (let k = 0; k < 120; k++) w.step()
      assert.ok(Math.abs(w.motion('carriage').velocityMmS[2] - 100) < 0.001)
      w.reset('carriage')
      assert.deepEqual(w.strandState().pile0.attachmentLoad!.newtons, [0, 0, 0])
      w.step()
      assert.ok(Math.abs(w.motion('carriage').velocityMmS[2]) < 0.001)
    }
  })
  for (const axis of ['locked', 'y', 'z']) {
    test(
      backend + ' shares an eccentric impulse without recoil around a blocked axis ' + axis,
      async (t) => {
        const w = await fixture(backend, 'axial', 2, 1, [1], axis)
        t.after(() => w.free())
        w.impulse('carriage', [0, 0, 300])
        w.step()
        const { velocityMmS, spinRadS } = w.motion('carriage')
        // Three equal masses share the linear impulse. No X spin is allowed,
        // so the two offset nodes require 2 * 2 * 100 kg mm²/s of reaction.
        assert.ok(Math.abs(velocityMmS[2] - 100) < 0.0001, JSON.stringify(velocityMmS))
        assert.ok(Math.hypot(velocityMmS[0], velocityMmS[1]) < 0.0001)
        assert.ok(Math.hypot(...spinRadS) < 0.0001)
        assert.ok(Math.abs(w.strandState().pile0.attachmentLoad!.torqueNmm[0] + 48) < 0.0001)
      },
    )
  }
  for (const axis of [undefined, 'x'])
    test(
      backend + ' an eccentric load rotates about the combined center of mass ' + (axis ?? 'free'),
      async (t) => {
        // A simultaneous Y moment must not leak into the X solve through
        // the off-diagonal inertia of the two offset nodes.
        const w = await fixture(backend, 'axial', 2, 1, [1], axis, axis ? 3 : 0)
        t.after(() => w.free())
        w.impulse('carriage', [0, 0, 300])
        w.step()
        // One kg each at (y,z) = (0,0), (2,5), (2,10).
        const inertia = (12 ** 2 + 2 ** 2) / 12 + 8 + 125 - 3 * ((4 / 3) ** 2 + 5 ** 2)
        const spin = -400 / inertia
        const { velocityMmS, spinRadS } = w.motion('carriage')
        assert.ok(Math.hypot(spinRadS[1], spinRadS[2]) < 0.0001)
        assert.ok(Math.abs(spinRadS[0] - spin) < 0.0001)
        assert.ok(Math.abs(velocityMmS[1] - 5 * spin) < 0.0001)
        assert.ok(Math.abs(velocityMmS[2] - (100 - (4 * spin) / 3)) < 0.0001)
      },
    )
}
