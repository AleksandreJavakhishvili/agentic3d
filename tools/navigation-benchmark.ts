// Exercise the same navigation command as the CLI and count every contact
// while independently playing back its inputs on each edited course.
import { createSession, evaluate } from '../src/sdk.js'
import { z } from 'zod'
import harbor from '../examples/harbor-shift.json' with { type: 'json' }
import crossing from '../examples/crossing.json' with { type: 'json' }
import { navigateGame, navigationShape } from '../src/game/navigate.js'
import { runInputs } from '../src/game/session.js'
import level from '../examples/tide-gardens.json' with { type: 'json' }

const reroute = process.argv.includes('--reroute')
const timed = reroute || process.argv.includes('--timed')
const schema = z.strictObject(navigationShape)

function* courses(backend: string) {
  if (timed) {
    for (const speed of reroute ? [32, 38, 44, 50] : [18, 25, 38, 50])
      for (const phase of [0, 60, 120, 180, 240, 300, 360, 420]) {
        const scene = structuredClone(reroute ? harbor : crossing)
        scene.physics.backend = backend
        scene.game.entities.pearl.controller.speed = speed
        const options = schema.parse({
          floor: 'deck',
          target: [reroute ? 74 : 50, 0],
          margin: reroute ? 2 : 1,
          timing: { reroute },
          inputs: phase ? [{ x: 0, y: 0, ticks: phase }] : [],
        })
        yield { scene, options, settings: { speed, phase } }
      }
    return
  }
  for (const speed of [45, 68, 82])
    for (const angle of [-10, 0, 10])
      for (const y of [-28, -22, -16]) {
        const scene = structuredClone(level)
        scene.physics.backend = backend
        scene.instances.lock0.position[1] = y
        scene.instances.lock1.rotation[2] = angle
        scene.game.entities.pearl.controller.speed = speed
        const options = schema.parse({ floor: 'deck', target: [76, 0], margin: 1.5, maxTicks: 2000 })
        yield { scene, options, settings: { speed, angle, y } }
      }
}
for (const backend of ['native', 'rapier']) {
  const results = []

  for (const { scene, options, settings } of courses(backend)) {
    const frame = evaluate(scene)
    const route = await navigateGame(frame, options)
    const baseline = timed
      ? await navigateGame(frame, {
          ...options,
          timing: reroute ? { ...options.timing!, reroute: false } : undefined,
        })
      : undefined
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
        ...settings,
        ...(baseline
          ? {
              baseline: baseline.status,
              verified: route.timing?.verified,
              trials: route.timing?.trials.length,
            }
          : {}),
        reason: route.plan.reason,
        ticks,
        status,
        obstacles: [...obstacles],
      })
    } finally {
      session.free()
    }
  }
  const cleanWins = results.filter(
    (r) => r.status === 'won' && !r.obstacles.length && (!timed || r.verified),
  ).length
  console.log(
    JSON.stringify({
      backend,
      total: results.length,
      cleanWins,
      ...(timed ? { baselineWins: results.filter((r) => r.baseline === 'won').length } : {}),
      results,
    }),
  )
  if (cleanWins !== results.length) process.exitCode = 1
}
