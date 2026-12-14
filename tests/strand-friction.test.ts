import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { diagnoseImpact, openStudio, openPhysics } from '../src/sdk.js'
import { single } from '../verification/strand-fixture.js'
import { frictionCrossing } from '../examples/fiber-crossing.js'
import { checkContactSource, contactSource, certificateSchema } from '../src/physics/certificate.js'
import { frictionImpulse } from '../src/physics/contact-friction.js'

const check = !!process.env.TEST_LEAN
const fiber = { entity: 'brush', body: 'shoe', link: 0 }
const laws = ['normalClosure', 'coulomb', 'passivity'] as const
for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' an uncoupled fiber sticks or slips under the same lateral drive', async (t) => {
    for (const ccd of [false, true])
      for (const mu of [0, 0.1, 2]) {
        const frame = single(backend, 'box', [-0.25, 0, 11.2], false, [18, 24, -60], ccd)
        frame.scene.fibers!.brush.dynamics!.solidFriction = mu
        const w = await openPhysics(frame)
        t.after(() => w.free())
        w.step()
        const tip = w.strandNodes('brush')[0].tip
        const vel = tip.positionMm.map((x, i) => (x - tip.previousMm[i]) / w.dt)
        const ratio = Math.min(1, (mu * 60) / 30)
        for (const [i, expected] of [18 * ratio, 24 * ratio, -60].entries())
          assert.ok(Math.abs(vel[i] - expected) < 1e-4, JSON.stringify(vel))
        const { friction } = w.strandState().brush.solidContact!
        if (!mu) assert.equal(friction, undefined)
        else
          assert.deepEqual(friction, {
            coefficient: mu,
            sticking: Number(mu === 2),
            sliding: Number(mu === 0.1),
            limitHits: 0,
          })
        w.reset('shoe')
        assert.equal(w.strandState().brush.solidContact!.friction?.sliding ?? 0, 0)
      }
  })
  test(
    backend + ' off-center friction transfers the opposite impulse and preserves linear momentum',
    async (t) => {
      for (const mu of [0.1, 2]) {
        const frame = single(backend, 'box', [-0.25, 0, 11.2], true, [30, 0, -60], true)
        frame.scene.fibers!.brush.dynamics!.solidFriction = mu
        const w = await openPhysics(frame)
        t.after(() => w.free())
        w.step()
        const tip = w.strandNodes('brush')[0].tip
        const report = w.strandState().brush.solidContact!
        const v = w.motion('shoe').velocityMmS
        const push = report.impulseKgMmS!.shoe
        for (const [i, initial] of [30, 0, -60].entries()) {
          const speed = (tip.positionMm[i] - tip.previousMm[i]) / w.dt
          assert.ok(Math.abs(v[i] + speed - initial) < 1e-4)
          assert.ok(Math.abs(push[i] + speed) < 1e-4)
        }
        assert.ok(push[0] < 0 && push[2] > 0)
        assert.ok(Math.abs(push[0]) <= mu * push[2] + 1e-7)
        assert.equal(report.friction!.sliding, Number(mu === 0.1))
      }
    },
  )
  test(backend + ' swept contact laws recheck measured normal speed, slip and work', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    for (const mu of [0.15, 1]) {
      const scene = frictionCrossing(backend, mu)
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Coulomb friction',
        scene,
      })
      const args = { revision, steps: 1 }
      const out = await studio.call('simulate', {
        ...args,
        certificate: { tick: 1, fiber, laws: [...laws], check },
      })
      assert.deepEqual(out.frames, (await studio.call('simulate', args)).frames)
      const cert = out.certificate!
      assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
      const text = await readFile(cert.observations, 'utf8')
      const packet = JSON.parse(text)
      assert.equal(packet.version, 13)
      if (mu === 1) {
        const review = await studio.call('review_impact', {
          packetId: cert.packetId,
          sha256: cert.sha256,
          check,
          formulas: [{ name: 'approach', expression: 'before.n < 0' }],
        })
        assert.equal(
          review.certificate.status,
          check ? 'verified' : 'unchecked',
          JSON.stringify(review.certificate),
        )
        const child = JSON.parse(await readFile(review.certificate.observations, 'utf8'))
        assert.equal(child.version, 14)
        assert.deepEqual(child.filter.laws, packet.filter.laws)
        assert.deepEqual(child.impact, packet.impact)
      }
      assert.equal(packet.impact.coefficient, mu)
      const slip = Math.hypot(...packet.impact.afterMmS.slice(1))
      assert.ok(mu === 1 ? slip < 1e-4 : slip > 80)
      assert.equal((await contactSource(text)).source, await readFile(cert.lean, 'utf8'))
      if (!check) continue
      if (mu === 0.15)
        for (const name of laws) {
          const altered = JSON.parse(text)
          altered.filter.laws = [name]
          if (name === 'normalClosure') altered.impact.afterMmS[0] = 5
          if (name === 'coulomb') altered.impact.impulsePerMassMmS[1] = 1e4
          if (name === 'passivity') altered.impact.afterMmS[0] = 1e5
          const result = await checkContactSource((await contactSource(JSON.stringify(altered))).source)
          assert.equal(result.status, 'rejected')
          if (result.status === 'rejected') assert.equal(result.failedCheck, name)
        }
      if (mu === 1 && backend === 'rapier') {
        packet.filter.laws = ['coulomb']
        packet.filter.velocityToleranceMmS = 0
        const strict = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
        assert.equal(strict.status, 'rejected')
      }
    }
  })
}
test('law names are closed and cannot inject proof text', () => {
  for (const names of [[], ['unknown'], ['normalClosure', 'normalClosure'], ['passivity; sorry']])
    assert.throws(() => certificateSchema.parse({ tick: 1, fiber, laws: names }))
})
test('coupled impulses satisfy closure, work and the circular friction bound', () => {
  for (const nu of [-1, 0, 1])
    for (const nv of [-0.8, 0.8])
      for (const mu of [0.01, 0.5, 2, 10])
        for (const x of [-10, 0, 10])
          for (const y of [0, 3]) {
            const { n, j, k, limited } = frictionImpulse(-2, x, y, mu, 3, nu, nv, 2, 0.2, 1)
            assert.ok(!limited)
            const post = [
              -2 + 3 * n + nu * j + nv * k,
              x + nu * n + 2 * j + 0.2 * k,
              y + nv * n + 0.2 * j + k,
            ]
            assert.ok(Math.abs(post[0]) < 1e-10)
            assert.ok(Math.hypot(j, k) <= mu * n + 1e-10)
            assert.ok(j * post[1] + k * post[2] + mu * n * Math.hypot(post[1], post[2]) < 1e-9)
            assert.ok(n * (-2 + post[0]) + j * (x + post[1]) + k * (y + post[2]) <= 1e-10)
          }
})

test('custom impact equations carry units and replay from the recorded impulse', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'impact equations',
    scene: frictionCrossing('native', 0.15),
  })
  const simulate = (expression: string) =>
    studio.call('simulate', {
      revision,
      steps: 1,
      certificate: {
        tick: 1,
        fiber,
        check,
        formulas: [
          { name: 'closure', expression: 'abs(after.n) <= 0.0001 * mm_s' },
          { name: 'slip', expression },
        ],
      },
    })
  for (const [expression, pattern] of [
    ['mu < exact(mu)', /Expected exact/],
    ['mu < exact(1 + 2)', /Expected exact/],
    ['after.n < exact(0.1)', /Incompatible units/],
    ['after.n < 2', /Incompatible units/],
    ['after.n + sq(before.u) >= 0', /Incompatible units/],
    ['abs(after.n) <= 0; end', /Unexpected token/],
    ['before.z == 0', /impact field/],
    ['sq(sq(sq(sq(mu)))) > 0', /degree/],
    ['1 == 1', /observed/],
    ['mu' + '+1'.repeat(50) + ' > 0', /96 tokens/],
    ['mu < ' + '9'.repeat(25), /24 characters/],
  ] as const)
    await assert.rejects(simulate(expression), pattern)
  const slip = 'sq(after.u) + sq(after.v)'
  const cert = (await simulate(slip + ' > sq(80 * mm_s)')).certificate!
  assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
  assert.deepEqual(cert.formulaChecks, [
    { name: 'closure', velocityPower: 1 },
    { name: 'slip', velocityPower: 2 },
  ])
  const data = await readFile(cert.observations, 'utf8')
  const packet = JSON.parse(data)
  assert.equal(packet.version, 14)
  assert.equal((await contactSource(data)).source, await readFile(cert.lean, 'utf8'))
  const downgraded = { ...packet, version: 13 }
  await assert.rejects(contactSource(JSON.stringify(downgraded)))
  packet.filter.formulas[0].expression = 'mu + after.n == 0'
  await assert.rejects(contactSource(JSON.stringify(packet)), /closure.*units/)
  assert.deepEqual(cert.formulaViolations, [])
  const changed = diagnoseImpact(data, [
    { name: 'fiber', expression: 'sq(after.u) + sq(after.v) <= sq(1 * mm_s)' },
  ])
  assert.equal(changed.points, 1)
  assert.equal(changed.formulaViolations[0].sample, 0)
  assert.equal(changed.formulaViolations[0].right, '1')
  assert.equal(changed.formulaChecks[0].velocityPower, 2)
  const rounded = (await simulate('mu + exact(0.1) == mu + 0.1')).certificate!
  assert.equal(rounded.status, check ? 'rejected' : 'unchecked')
  assert.equal(rounded.formulaViolations?.length, 1)
  assert.equal(
    rounded.formulaViolations?.[0].difference,
    '-0.0000000000000000055511151231257827021181583404541015625',
  )
  if (rounded.status === 'rejected') {
    assert.equal(rounded.failedFormulaIndex, 1)
    assert.equal(rounded.failedSample, 0)
  }
  for (const expression of [
    'mu + exact(0.1) + exact(0.20) == mu + exact(0.3)',
    'sq(exact(0.1) * after.u) == exact(0.01) * sq(after.u)',
    'mu + exact(9007199254740993) > mu + 9007199254740992',
    'mu + exact(0.1) < mu + 0.1',
  ]) {
    const result = (await simulate(expression)).certificate!
    assert.equal(result.status, check ? 'verified' : 'unchecked', expression + JSON.stringify(result))
    assert.deepEqual(result.formulaViolations, [])
  }
  if (!check) return
  const failed = (await simulate(slip + ' <= sq(1 * mm_s)')).certificate!
  assert.equal(failed.status, 'rejected', JSON.stringify(failed))
  if (failed.status === 'rejected') assert.equal(failed.failedFormula, 'slip')
  const altered = JSON.parse(data)
  altered.impact.afterMmS[0] = 2
  const replay = await contactSource(JSON.stringify(altered))
  const result = await checkContactSource(replay.source, replay.formulaChecks)
  assert.equal(result.status, 'rejected')
  if (result.status === 'rejected') assert.equal(result.failedFormula, 'closure')
  const mixed = JSON.parse(data)
  mixed.filter.laws = ['passivity']
  mixed.filter.formulas = [
    { name: 'exact', expression: '(9007199254740992 + mu) - 9007199254740992 == mu' },
    { name: 'load', expression: 'impulse.n > -before.n' },
  ]
  const verified = await checkContactSource((await contactSource(JSON.stringify(mixed))).source)
  assert.equal(verified.status, 'verified', JSON.stringify(verified))
})

test('impact formula identifiers are unique and bounded', () => {
  const formula = { name: 'approach', expression: 'before.n < 0' }
  for (const formulas of [
    [],
    [formula, formula],
    [{ ...formula, name: 'unsafe; sorry' }],
    Array.from({ length: 9 }, (_, i) => ({ ...formula, name: 'case' + i })),
  ]) {
    assert.throws(() => certificateSchema.parse({ tick: 1, fiber, formulas }))
  }
})
