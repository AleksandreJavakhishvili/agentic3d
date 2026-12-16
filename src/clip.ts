import type { Scene } from './types.js'

// A different sample rate may succeed. Invalid input and unrelated engine errors propagate.
export class MotionSamplingError extends Error {}

export type Pose = Pick<Scene, 'camera' | 'lights' | 'exposure'> & {
  matrices: number[][]
  positions?: Record<string, number[]>
}
export type Clip = { names: string[]; poses: Pose[]; times: number[] }
export const previewFps = 30
export const previewDuration = (scene: Scene) => Math.min(60, scene.animation?.duration ?? 3)

export function sampleTimes(duration: number, fps: number) {
  const times = Array.from({ length: Math.ceil(duration * fps) }, (_, i) => i / fps)
  if (Math.fround(times[times.length - 1]) >= Math.fround(duration)) times.pop()
  times.push(duration)
  return times
}

export function deforms(scene: Scene, name: string) {
  return !!(
    scene.rigs?.[name] ||
    scene.physics?.cloth?.[name] ||
    scene.fibers?.[name]?.compressAgainst ||
    scene.fibers?.[name]?.dynamics
  )
}
