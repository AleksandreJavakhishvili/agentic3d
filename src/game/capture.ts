import { fiberMotion } from '../fibers.js'
import { stageSampler } from '../animation.js'
import { z } from 'zod'
import { inputTicks, recording, type Recording } from './inputs.js'
import { totalTicks } from '../recording.js'
import { freezeFrame } from '../motion.js'
import { evaluate } from '../scene.js'
import type { Scene, Frame } from '../types.js'
import { createSession } from './session.js'

export const stillReplay = recording.extend({
  tick: z
    .int()
    .nonnegative()
    .optional()
    .describe('Absolute sandbox tick, defaults to the end of the recording'),
})
export async function* replaySnapshots(rest: Frame, recorded: Recording, ticks: Iterable<number>) {
  const data = recording.parse(recorded)
  const end = totalTicks(data.inputs)
  const controls = inputTicks(data.inputs)
  const session = await createSession(rest)
  try {
    let previous = 0
    for (const tick of ticks) {
      if (!Number.isSafeInteger(tick) || tick < previous || tick > end)
        throw Error('Expected ordered replay ticks from 0 to ' + end)
      while (previous < tick && !session.finished) {
        const input = controls.next()
        if (input.done) throw Error('Replay controls exhausted')
        session.step(input.value)
        previous++
      }
      previous = tick
      yield { requestedTick: tick, backend: session.backend, dt: session.dt, state: session.snapshot() }
    }
  } finally {
    session.free()
  }
}

/** Advance a single session. A terminal game holds its last displayed pose. */
export async function* gameFrames(
  scene: Scene,
  recorded: Recording,
  ticks: Iterable<number>,
): AsyncGenerator<Frame> {
  const rest = evaluate(scene)
  const deform = fiberMotion(rest)
  const stage = stageSampler(rest.scene)
  for await (const { state, dt } of replaySnapshots(rest, recorded, ticks)) {
    const { transforms, hidden, ticks: elapsed } = state
    const invisible = new Set(hidden)
    const objects: Frame['model']['objects'] = {}
    for (const [name, object] of Object.entries(rest.model.objects)) {
      if (!invisible.has(name))
        objects[name] = { ...object, matrix: transforms[name] ?? object.matrix.slice() }
    }
    const shot = stage(elapsed * dt)
    if (state.camera) shot.camera = state.camera
    yield deform({
      scene: { ...rest.scene, ...shot },
      model: { meshes: rest.model.meshes, objects },
    })
  }
}

export async function freezeGame(scene: Scene, replay: z.input<typeof stillReplay>) {
  const { inputs, tick } = stillReplay.parse(replay)
  for await (const frame of gameFrames(scene, { inputs }, [tick ?? totalTicks(inputs)]))
    return freezeFrame(frame)
  throw Error('Missing replay frame')
}
