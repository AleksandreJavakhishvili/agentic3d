import { pressScene } from './press.js'

export function brushGame(backend: 'native' | 'rapier' = 'native') {
  const { animation, ...base } = pressScene(true, backend)
  base.fibers.brush.count = 120
  const { brush } = base.fibers
  if (!('dynamics' in brush)) throw Error('First Touch requires a dynamic brush')
  const fibers = {
    brush: {
      ...brush,
      dynamics: { ...brush.dynamics, ccd: true, selfCollision: true, solidFriction: 0.4 },
    },
  }
  base.parts.shoe.position = [-42, 0, 9]
  return {
    ...base,
    fibers,
    name: 'First Touch',
    camera: { eye: [-12, -125, 96], target: [-12, 0, 9], span: 100 },
    physics: {
      ...base.physics,
      gravity: [0, 0, 0],
      strandNodeMassKg: 0.00001,
      bodies: { pad: { type: 'fixed', shape: 'box' }, shoe: { type: 'dynamic', shape: 'box' } },
    },
    game: {
      mode: 'sandbox',
      player: 'shoe',
      instructions: 'Steer the brass plate into the teal bristles.',
      goal: 1,
      entities: { shoe: { controller: { speed: 30, response: 12 } } },
      rules: [
        {
          on: { type: 'strandSolid', entity: 'brush', body: 'shoe' },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  }
}
