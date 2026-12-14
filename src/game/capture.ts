import { z } from 'zod'
import { inputSchema } from '../game.js'
import { freezeFrame } from '../motion.js'
import { evaluate } from '../scene.js'
import type { Scene, Frame } from '../types.js'
import { createSession, inputTicks } from './session.js'

export const recording = z.strictObject({ inputs: inputSchema })
export const stillReplay = recording.extend({
  tick: z
    .int()
    .nonnegative()
    .optional()
    .describe('Absolute sandbox tick, defaults to the end of the recording'),
})
export type Recording = z.input<typeof recording>
export const recordedTicks = ({ inputs }: Recording) => inputs.reduce((sum, run) => sum + run.ticks, 0)

/** Advance a single session. A terminal game holds its last displayed pose. */
export async function* gameFrames(
  scene: Scene,
  recorded: Recording,
  ticks: Iterable<number>,
): AsyncGenerator<Frame> {
  const rest = evaluate(scene)
  const data = recording.parse(recorded)
  const end = recordedTicks(data)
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
      const { transforms, hidden } = session.snapshot()
      const invisible = new Set(hidden)
      const objects: Frame['model']['objects'] = {}
      for (const [name, object] of Object.entries(rest.model.objects)) {
        if (!invisible.has(name))
          objects[name] = { ...object, matrix: transforms[name] ?? object.matrix.slice() }
      }
      yield { scene: rest.scene, model: { meshes: rest.model.meshes, objects } }
    }
  } finally {
    session.free()
  }
}

export async function freezeGame(scene: Scene, replay: z.input<typeof stillReplay>) {
  const { inputs, tick } = stillReplay.parse(replay)
  for await (const frame of gameFrames(scene, { inputs }, [tick ?? recordedTicks({ inputs })]))
    return freezeFrame(frame)
  throw Error('Missing replay frame')
}
