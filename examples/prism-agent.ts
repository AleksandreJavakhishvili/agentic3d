// Pipe stdout into the play command or save it as an offline recording.
import { createRecorder, createSession, evaluate, type RayQuery } from '../src/sdk.js'
import level from './prism-lock.json' with { type: 'json' }
import { pathToFileURL } from 'node:url'

export async function navigate(scene: unknown) {
  const frame = evaluate(scene)
  const session = await createSession(frame)
  try {
    const recorder = createRecorder()
    const forward: RayQuery = { from: 'pearl', direction: [1, 0, 0], maxDistance: 200 }
    const radius = frame.scene.parts!.pearl.dimensions[0] / 2
    let held = false
    while (!session.finished && recorder.ticks < 1200) {
      const [wall] = session.castRays([forward])
      // Pulse action at contact distance. A successful switch reveals the next
      // solid face through the same ray on the following tick.
      const action: boolean = !held && !!wall && wall.distance <= radius + 0.02
      const input = { x: 1, y: 0, action }
      session.step(input)
      recorder.append(input)
      held = action
    }
    if (session.snapshot().status !== 'won') throw Error('Route failed')
    return recorder.snapshot()
  } finally {
    session.free()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(await navigate(level)))
