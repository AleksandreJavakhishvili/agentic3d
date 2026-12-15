import { Quaternion, Vector3 } from 'three'
import type { poseSampler } from '../animated-pose.js'
import type { Scene } from '../types.js'

export function driver(scene: Scene, name: string, compile: ReturnType<typeof poseSampler>) {
  if (!scene.animation) throw Error('Kinematic body requires animation: ' + name)
  const chain = compile(name)
  if (chain.root) throw Error('Kinematic body cannot inherit another physics body: ' + name)
  if (!chain.driven) throw Error('Missing position or rotation track for kinematic body ' + name)
  return {
    turn: chain.turn,
    keyTimes: chain.keyTimes,
    drive(seconds: number) {
      const pose = chain.at(seconds)
      return {
        position: new Vector3().setFromMatrixPosition(pose),
        rotation: new Quaternion().setFromRotationMatrix(pose).normalize(),
      }
    },
  }
}
