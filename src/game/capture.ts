import { rigSampler, stageSampler } from '../animation.js'
import { z } from 'zod'
import { inputTicks, recording, type Recording } from './inputs.js'
import { totalTicks } from '../recording.js'
import { freezeFrame, type TickObserver } from '../motion.js'
import { evaluate } from '../scene.js'
import type { Scene, Frame } from '../types.js'
import { createSession, visibleObjects } from './session.js'

export type ReplayObserver = (
  tick: number,
  session: Parameters<TickObserver>[1] & { hiddenObjects(): readonly string[] },
) => void

export const stillReplay = recording.extend({
  tick: z
    .int()
    .nonnegative()
    .optional()
    .describe('Absolute sandbox tick, defaults to the end of the recording'),
})
export async function* replaySnapshots(
  rest: Frame,
  recorded: Recording,
  ticks: Iterable<number>,
  observe?: ReplayObserver,
) {
  const data = recording.parse(recorded)
  const end = totalTicks(data.inputs)
  const controls = inputTicks(data.inputs)
  const session = await createSession(rest)
  try {
    observe?.(0, session)
    let previous = 0
    for (const tick of ticks) {
      if (!Number.isSafeInteger(tick) || tick < previous || tick > end)
        throw Error('Expected ordered replay ticks from 0 to ' + end)
      while (previous < tick && !session.finished) {
        const input = controls.next()
        if (input.done) throw Error('Replay controls exhausted')
        session.step(input.value)
        previous++
        observe?.(previous, session)
      }
      previous = tick
      yield {
        requestedTick: tick,
        backend: session.backend,
        dt: session.dt,
        state: session.visualSnapshot(),
      }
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
  observe?: ReplayObserver,
): AsyncGenerator<Frame> {
  const rest = evaluate(scene)
  const rig = rigSampler(rest.scene)
  const stage = stageSampler(rest.scene)
  for await (const { state, dt } of replaySnapshots(rest, recorded, ticks, observe)) {
    const elapsed = state.ticks
    const objects = visibleObjects(rest, state)
    const shot = stage(elapsed * dt)
    if (state.camera) shot.camera = state.camera
    const meshes = state.positions ? { ...rest.model.meshes } : rest.model.meshes
    for (const [id, positions] of Object.entries(state.positions ?? {})) {
      const key = objects[id].mesh
      meshes[key] = { ...meshes[key], positions }
    }
    yield {
      scene: { ...rest.scene, ...shot, ...rig(elapsed * dt) },
      model: { meshes, objects },
    }
  }
}

export async function freezeGame(scene: Scene, replay: z.input<typeof stillReplay>) {
  const { inputs, tick } = stillReplay.parse(replay)
  for await (const frame of gameFrames(scene, { inputs }, [tick ?? totalTicks(inputs)]))
    return freezeFrame(frame)
  throw Error('Missing replay frame')
}
