import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openStudio } from '../src/sdk.js'
import example from '../examples/mesh.json' with { type: 'json' }

const box = { shape: 'box', dimensions: [2, 2, 2], material: 'clay' }
async function fixture(t: { after: (fn: () => void) => void }) {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = {
    ...example,
    parts: {
      left: { ...box, position: [-2, 0, 1] },
      right: { ...box, position: [2, 0, 1] },
      parent: { ...box, position: [0, 0, 1], rotation: [0, 90, 0] },
      child: { ...box, parent: 'parent', position: [1, 0, 0] },
      tip: { ...box, shape: 'cone', rotation: [180, 0, 0], position: [0, 0, 1] },
    },
  }
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'feet',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  return studio
}
test('support polygon bridges separate feet and gives signed edge margins', async (t) => {
  const studio = await fixture(t)
  const args = { objects: ['left', 'right'], planeZ: 0 }
  const report = await studio.call('support', { ...args, loadXY: [0, 0] })
  assert.equal(report.allSeated, true)
  assert.equal(report.areaMm2, 12)
  assert.equal(report.vertices, 4)
  assert.equal(report.marginMm, 1)
  assert.equal((await studio.call('support', { ...args, loadXY: [4, 0] })).marginMm, -1)
  await assert.rejects(studio.call('support', { ...args, objects: ['left', 'left'] }), /distinct/)
  await assert.rejects(studio.call('support', { ...args, objects: ['absent'] }), /Unknown/)
})
test('seat verifies parent-relative shifts, retains temporary edits and leaves history alone', async (t) => {
  const studio = await fixture(t)
  const args = { objects: ['child', 'right'], planeZ: 0 }
  const report = await studio.call('support', {
    ...args,
    seat: true,
    changes: { parts: { right: { position: [3, 0, 2] } } },
  })
  assert.deepEqual(
    report.parts.map((p) => p.state),
    ['embedded', 'floating'],
  )
  assert.equal(report.marginMm, null)
  assert.ok(report.fit?.verified.allSeated)
  assert.deepEqual(report.fit.changes.parts.right?.position, [3, 0, 1])
  const replay = await studio.call('support', { ...args, changes: report.fit.changes })
  assert.deepEqual(replay.parts, report.fit.verified.parts)
  assert.equal((await studio.call('inspect', {})).revision, report.revision)
  assert.equal((await studio.call('support', args)).parts[1].state, 'contact')
  await assert.rejects(
    studio.call('support', { ...args, seat: true, objects: ['child', 'parent'] }),
    /ancestors/,
  )
})
test('clipping contact edges distinguishes a point from a finite tolerance band', async (t) => {
  const studio = await fixture(t)
  const point = await studio.call('support', {
    objects: ['tip'],
    planeZ: 0,
    tolerance: 0,
    loadXY: [0, 0],
  })
  assert.equal(point.vertices, 1)
  assert.equal(point.marginMm, null)
  const band = await studio.call('support', { objects: ['tip'], planeZ: 0, tolerance: 0.5 })
  assert.ok(Math.abs(band.areaMm2 - Math.PI * 0.25 ** 2) < 0.001)
})
test('minimum support translation satisfies two active edges and rejects impossible margins', async (t) => {
  const studio = await fixture(t)
  const args = {
    objects: ['left', 'right'],
    planeZ: 0,
    seat: true,
    loadXY: [4, 2] as [number, number],
    minMargin: 0.5,
  }
  const result = await studio.call('support', args)
  assert.deepEqual(result.fit?.shiftXY, [1.5, 1.5])
  assert.equal(result.fit?.verified.marginMm, 0.5)
  const centered = await studio.call('support', { ...args, loadXY: [0, 0] })
  assert.deepEqual(centered.fit?.shiftXY, [0, 0])
  await assert.rejects(studio.call('support', { ...args, minMargin: 1.1 }), /exceeds/)
  await assert.rejects(studio.call('support', { ...args, seat: false }), /requires/)
})
