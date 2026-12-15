// Whole-world timing and deterministic samples for the two-link brush fixture.
import { createHash } from 'node:crypto'
import { brushScene } from '../../examples/brush.ts'
import { pairedBrush } from '../../examples/paired-brush.ts'
import { pressScene } from '../../examples/press.ts'
import { evaluate, openPhysics } from '../../src/sdk.ts'
const pairs = process.argv.includes('--pairs')
const ccd = process.argv.includes('--ccd')
const friction = process.argv.includes('--friction')
const attached = process.argv.includes('--attached')
function carrier() {
  const scene = brushScene()
  delete scene.animation
  scene.physics.strandNodeMassKg = 0.00001
  scene.physics.bodies.carriage = {
    type: 'dynamic',
    shape: 'box',
    mass: 0.04,
    angularVelocity: [0.5, 1, 0.4],
    velocity: [12, 0, 0],
  }
  const pile = scene.fibers.pile
  scene.fibers.fine = { ...pile, seed: 137, dynamics: { ...pile.dynamics, relativeMass: 0.4 } }
  return scene
}
for (const count of attached ? [96, 1024] : pairs ? [96, 513] : [120, 513]) {
  const scene = attached ? carrier() : pairs ? pairedBrush() : pressScene(true)
  if (friction) {
    if (pairs || attached) throw Error('Use --friction with the press fixture')
    delete scene.animation
    scene.physics.gravity = [0, 0, 0]
    scene.physics.strandNodeMassKg = 0.00001
    scene.physics.bodies.shoe = { type: 'dynamic', shape: 'box', mass: 0.25, velocity: [6, 2, -10] }
    scene.parts.shoe.position = [-4, 0, 16]
    scene.fibers.brush.dynamics.solidFriction = 0.4
  }
  for (const layer of Object.values(scene.fibers)) {
    layer.count = count
    if (ccd) layer.dynamics.ccd = true
  }
  const frame = evaluate(scene)
  const samples = []
  let digest
  for (let run = 0; run < 6; run++) {
    const world = await openPhysics(frame)
    try {
      const hash = createHash('sha256')
      let ms = 0
      for (let tick = 1; tick <= (pairs || attached ? 120 : 240); tick++) {
        const start = performance.now()
        world.step()
        ms += performance.now() - start
        if (tick % 20 === 0) {
          hash.update(
            JSON.stringify([
              ...Object.keys(scene.fibers).map((name) => world.strandNodes(name)),
              world.strandState(),
              ...(attached ? [world.motion('carriage')] : []),
              ...(friction ? [world.motion('shoe')] : []),
            ]),
          )
        }
      }
      const output = hash.digest('hex')
      if (digest && output !== digest) throw Error('Non-repeatable strand motion')
      digest = output
      if (run) samples.push(ms)
    } finally {
      world.free()
    }
  }
  console.log(
    JSON.stringify({
      friction,
      attached,
      pairs,
      ccd,
      count,
      medianMs: samples.sort((a, b) => a - b)[2],
      digest,
    }),
  )
}
