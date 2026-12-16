import { readFileSync } from 'node:fs'

// 5 mm free space before the deck catches the falling actor.
export function diagonalLift() {
  const scene = JSON.parse(readFileSync(new URL('./swing-gate.json', import.meta.url)))
  scene.name = 'Diagonal lift'
  scene.parts.pip.position = [-10, 0, 12]
  scene.parts.gate.position = [-10, 0, 2]
  scene.parts.gate.dimensions = [20, 20, 2]
  scene.animation.tracks = [{
    target: 'parts.gate.position',
    keys: [{ time: 0, value: [-10, 0, 2] }, { time: scene.physics.dt, value: [2, 6, 26] }],
  }]
  scene.game.rules = [{
    on: { type: 'walkPush', entity: 'pip', source: 'gate' },
    actions: [{ type: 'score', amount: 1 }],
  }]
  return scene
}
