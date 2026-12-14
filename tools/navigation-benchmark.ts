// Exercise the same navigation command as the CLI and count every contact
// while independently playing back its inputs on each edited course.
import { createSession, evaluate } from '../src/sdk.js'
import { navigateGame } from '../src/game/navigate.js'
import { runInputs } from '../src/game/session.js'
import level from '../examples/tide-gardens.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  const results = []
  for (const speed of [45, 68, 82])
    for (const angle of [-10, 0, 10])
      for (const y of [-28, -22, -16]) {
        const scene = structuredClone(level)
        scene.physics.backend = backend
        scene.instances.lock0.position[1] = y
        scene.instances.lock1.rotation[2] = angle
        scene.game.entities.pearl.controller.speed = speed
        const frame = evaluate(scene)
        const route = await navigateGame(frame, {
          floor: 'deck',
          target: [76, 0],
          margin: 1.5,
          tolerance: 0.5,
          inputs: [],
          maxTicks: 2000,
        })
        const obstacles = new Set<string>()
        const session = await createSession(frame, {
          rule() {},
          event(e) {
            if (e.type === 'contact' && e.other && [e.entity, e.other].includes('pearl')) {
              const peer = e.entity === 'pearl' ? e.other : e.entity
              if (peer !== 'deck') obstacles.add(peer)
            }
          },
        })
        try {
          runInputs(session, route.replay.inputs)
          const { ticks, status } = session.snapshot()
          results.push({
            speed,
            angle,
            y,
            reason: route.plan.reason,
            ticks,
            status,
            obstacles: [...obstacles],
          })
        } finally {
          session.free()
        }
      }
  const cleanWins = results.filter((r) => r.status === 'won' && !r.obstacles.length).length
  console.log(JSON.stringify({ backend, total: results.length, cleanWins, results }))
  if (cleanWins !== results.length) process.exitCode = 1
}
