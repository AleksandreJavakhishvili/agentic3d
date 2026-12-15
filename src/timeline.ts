import { z } from 'zod'
import { gameFrames, stillReplay, type ReplayObserver } from './game/capture.js'
import { motionFrames, simulationFrames, stillSimulation } from './motion.js'
import { totalTicks } from './recording.js'
import type { Scene } from './types.js'

export const captureShape = {
  replay: stillReplay.optional(),
  simulation: stillSimulation.optional(),
}
const captureSchema = z.object(captureShape)
export type CaptureSource = z.input<typeof captureSchema>

// Movies and GLB clips use the same fixed-step clock, even when their sample
// rates differ. A capture limits playback and holds the last pose thereafter.
export function timeline(scene: Scene, source: CaptureSource) {
  const { replay, simulation } = captureSchema.parse(source)
  if (simulation && replay) throw Error('Choose simulation or replay')
  if (simulation && !scene.physics) throw Error('Scene has no physics')
  if (
    replay &&
    (!scene.physics || !scene.game || !('mode' in scene.game) || scene.game.mode !== 'sandbox')
  )
    throw Error('Expected sandbox game')
  if (!simulation && !replay)
    return {
      duration: scene.animation?.duration ?? 1,
      frames: (times: number[]) => motionFrames(scene, times),
    }
  const available = replay ? totalTicks(replay.inputs) : 0
  const ticks = simulation?.tick ?? replay?.tick ?? available
  if (replay && ticks > available) throw Error('Replay tick exceeds recording length')
  const dt = scene.physics!.dt
  return {
    duration: ticks * dt,
    frames(times: number[], observe?: ReplayObserver) {
      const samples = times.map((time) => Math.min(ticks, Math.round(time / dt)))
      return replay
        ? gameFrames(scene, { inputs: replay.inputs }, samples, observe)
        : simulationFrames(scene, simulation!, samples)
    },
  }
}
