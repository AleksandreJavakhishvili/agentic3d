import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, sceneSchema } from '../src/sdk.js'
import { contactCertificate } from '../src/physics/certificate.js'
import ring from '../examples/ring-drop.json' with { type: 'json' }
import room from '../examples/physics.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  for (const shape of ['sphere', 'box', 'cylinder']) {
    test(backend + ' ' + shape + ' passes through the opening and bounces off the rim', async (t) => {
      const bodies = ring.physics.bodies
      const w = await openPhysics(
        evaluate({
          ...ring,
          parts: {
            ...ring.parts,
            through: { ...ring.parts.through, shape },
            rim: { ...ring.parts.rim, shape },
          },
          physics: {
            ...ring.physics,
            backend,
            bodies: { ...bodies, through: { ...bodies.through, shape }, rim: { ...bodies.rim, shape } },
          },
        }),
      )
      t.after(() => w.free())
      let first = 0
      for (let i = 1; i <= 40; i++) {
        w.step()
        for (const pair of w.contacts()) {
          assert.deepEqual(pair, ['form', 'rim'])
          first ||= i
        }
      }
      assert.equal(first, 12)
      assert.ok(Math.abs(w.motion('through').centerMm[2] + 4) < 1e-4)
      assert.ok(w.motion('rim').velocityMmS[2] > 45)
      if (shape === 'sphere') assert.ok(Math.abs(w.motion('rim').velocityMmS[2] - 50) < 1e-3)
    })
  }
  test(backend + ' a diagonal floor seam cannot deflect a falling sphere sideways', async (t) => {
    const w = await openPhysics(
      evaluate({
        ...room,
        parts: {
          tray: room.parts.tray,
          ball: { shape: 'sphere', material: 'brass', dimensions: [2, 2, 2], position: [0.75, 0, 6] },
        },
        physics: {
          backend,
          dt: 0.005,
          gravity: [0, 0, -100],
          bodies: {
            tray: { type: 'fixed', shape: 'box', contactSurface: 'mesh' },
            ball: { type: 'dynamic', shape: 'sphere' },
          },
        },
      }),
    )
    t.after(() => w.free())
    for (let i = 0; i < 240; i++) w.step()
    const {
      centerMm: [x, y, z],
      velocityMmS: v,
    } = w.motion('ball')
    assert.ok(Math.hypot(x - 0.75, y) < 1e-4)
    assert.ok(Math.abs(z - 1) < 0.01)
    assert.ok(Math.hypot(...v) < 1e-4)
  })
  test(
    backend + ' two-sided rotated zero-thickness panel reflects along its world normal',
    async (t) => {
      const n = [0.5, 0, Math.sqrt(3) / 2],
        base = [3, -4, 2]
      for (const sign of [-1, 1]) {
        const w = await openPhysics(
          evaluate({
            ...room,
            assets: {
              panel: {
                positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
                indices: [0, 1, 2, 0, 2, 3],
              },
            },
            parts: {
              panel: {
                shape: 'mesh',
                asset: 'panel',
                material: 'rim',
                dimensions: [18, 10, 1],
                position: base,
                rotation: [0, 30, 0],
              },
              ball: {
                shape: 'sphere',
                material: 'brass',
                dimensions: [2, 2, 2],
                position: base.map((x, i) => x + 4 * sign * n[i]),
              },
            },
            physics: {
              backend,
              dt: 0.005,
              gravity: [0, 0, 0],
              bodies: {
                panel: { type: 'fixed', shape: 'box', contactSurface: 'mesh', restitution: 1 },
                ball: {
                  type: 'dynamic',
                  shape: 'sphere',
                  velocity: n.map((x) => -30 * x * sign),
                  restitution: 1,
                },
              },
            },
          }),
        )
        t.after(() => w.free())
        for (let i = 0; i < 35; i++) w.step()
        const v = w.motion('ball').velocityMmS
        assert.ok(Math.hypot(...v.map((x, i) => x - 30 * sign * n[i])) < 0.01, JSON.stringify(v))
      }
    },
  )
}
test('mesh contacts reject sensor, wrong proxy and primitive entry timing', () => {
  const { bodies } = ring.physics
  for (const change of [{ sensor: true }, { shape: 'sphere' }, {}]) {
    const s = {
      ...ring,
      physics: {
        ...ring.physics,
        ...(!Object.keys(change).length ? { contactTiming: 'entry' } : {}),
        bodies: { ...bodies, form: { ...bodies.form, ...change } },
      },
    }
    assert.throws(() => evaluate(s), /Mesh contacts/)
  }
})
test('command simulation records the mesh impact without an opening contact', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, label: 'Open ring', scene: sceneSchema.parse(ring) })
  const r = await studio.call('simulate', {
    steps: 40,
    stride: 40,
    stop: { kind: 'contact', phase: 'begin', pair: ['form', 'rim'] },
  })
  assert.equal(r.breakpoint?.tick, 12)
})

test('a mesh impact cannot certify the proxy box as the contact surface', async (t) => {
  const collector = contactCertificate({ tick: 12, geometry: true }, 40)
  const world = await openPhysics(evaluate(ring), collector.probes)
  t.after(() => world.free())
  assert.throws(() => {
    for (let i = 0; i < 40; i++) world.step()
  }, /Mesh contact geometry is unsupported/)
})
