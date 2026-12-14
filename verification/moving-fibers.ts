import assert from 'node:assert/strict'
import { impactStatements, type ImpactReading } from '../src/physics/impact-laws.js'
import { movingCrossing, frictionCrossing } from '../examples/fiber-crossing.js'
import { evaluate, openPhysics } from '../src/sdk.js'
import { fiberStatement, type FiberData } from '../src/physics/fiber-certificate.js'

export async function* movingFiberChecks() {
  let count = 0
  for (const [shape, expected] of [
    ['sphere', 22],
    ['box', 34],
    ['cylinder', 26],
  ] as const) {
    let hits = 0
    for (const backend of ['native', 'rapier'] as const)
      for (const link of [0, 1])
        for (const y of [3.3, 4.2, 5, 5.8, 6.5])
          for (const spin of [-4, 2]) {
            const scene = movingCrossing(backend)
            scene.parts!.shoe.position = [-14, y, link ? 9 : 4.7]
            const shoe = scene.parts!.shoe
            shoe.shape = scene.physics!.bodies.shoe.shape = shape
            if (shape !== 'sphere') shoe.rotation = [20, 12, 8]
            const pad = scene.physics!.bodies.pad
            assert.ok(pad.type === 'dynamic')
            pad.angularVelocity = [0, 0, spin]
            let sample: FiberData | undefined
            const world = await openPhysics(evaluate(scene), {
              fiberProbe: {
                entity: 'brush',
                body: 'shoe',
                link,
                tick: 1,
                substep: 1,
                record(packet) {
                  sample = packet
                },
              },
            })
            try {
              world.step()
            } finally {
              world.free()
            }
            assert.ok(sample)
            if (sample.entry) hits++
            yield `namespace MovingFiber${count}\n${fiberStatement(sample)}\nend MovingFiber${count}`
            count++
          }
    assert.equal(hits, expected, shape)
  }
  assert.equal(count, 120)
  for (const backend of ['native', 'rapier'] as const) {
    for (const [index, mu] of [0, 0.15, 1, 4].entries()) {
      let reading: ImpactReading | undefined
      const world = await openPhysics(evaluate(frictionCrossing(backend, mu)), {
        fiberProbe: {
          entity: 'brush',
          body: 'shoe',
          tick: 1,
          substep: 1,
          link: 0,
          record() {},
          impact(sample) {
            reading = sample
          },
        },
      })
      try {
        world.step()
      } finally {
        world.free()
      }
      assert.ok(reading)
      const name = 'Drag_' + backend + '_' + index
      yield [
        'namespace ' + name,
        ...impactStatements(['normalClosure', 'coulomb', 'passivity'], reading).statements,
        'end ' + name,
      ].join('\n')
    }
  }
}
