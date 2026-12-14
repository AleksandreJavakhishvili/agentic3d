import type { z } from 'zod'
import { commands, execute } from './commands.js'
import { Store } from './store.js'
export type { Frame, Model, Scene, Geometry } from './types.js'
export { evaluate } from './scene.js'
export { sceneSchema, patchSchema } from './schema.js'
export { importOBJ } from './assets.js'

type Registry = typeof commands
export type Command = keyof Registry
export type Input<K extends Command> = z.input<Registry[K]['schema']>
export type Result<K extends Command> = Awaited<ReturnType<Registry[K]['run']>>

/** Opens the same workspace as the CLI, MCP server and viewer. */
export function openStudio() {
  const store = new Store()
  let closed = false
  return {
    async call<K extends Command>(name: K, input: Input<K>): Promise<Result<K>> {
      if (closed) throw Error('Studio is closed')
      // Dynamic lookup loses the correlation between a command key and its return type.
      return (await execute(store, name, input)) as Result<K>
    },
    close() {
      if (!closed) store.close()
      closed = true
    },
  }
}
export { glb } from './glb.js'
export { readShot, fitShot, sceneShot } from './shot.js'
export { createRecorder, type Recording } from './game/inputs.js'
export { createSession } from './game/session.js'
export type { PathQuery } from './physics/path.js'
export type { RayHit, RayQuery } from './physics/rays.js'
export { openPhysics } from './physics.js'
export { cutSchema, cutGeometry } from './diamond/cuts.js'
export { analyzeCut } from './diamond/analysis.js'
export { droneSchema } from './drone/scenario.js'
export { createSession as createDroneSession } from './drone/session.js'
export { createHoverEpisode } from './drone/episode.js'
export { motionFrames, freezeMotion, freezeSimulation } from './motion.js'
export { gameFrames, freezeGame } from './game/capture.js'
export { compose } from './compose.js'

export { traceMetered } from './metering.js'

export { describeInput } from './discovery.js'
