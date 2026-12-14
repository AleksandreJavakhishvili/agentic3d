import { compose } from '../src/compose.js'
import { evaluate } from '../src/scene.js'

// The course and controls are all ordinary scene data.
export const demo = {
  inputs: [
    { x: 0, y: 0, ticks: 161 },
    { x: 0, y: 0, ticks: 1, action: true },
    { x: 0, y: 0, ticks: 179 },
    { x: 0, y: 0, ticks: 1, action: true },
    { x: 0, y: 0, ticks: 258 },
  ],
}
export function updraft(backend: 'native' | 'rapier' = 'native') {
  const { mat, add, box, scene, light } = compose('Updraft')
  const gold = mat('sun', '#ffbf39', 0.32, 'metal'),
    ember = mat('silk', '#ff512c'),
    milk = mat('linen', '#fff2c8'),
    water = mat('lake', '#335981'),
    jade = mat('jade', '#30e6b7'),
    night = mat('night', '#13233f'),
    pine = mat('pine', '#137779'),
    slate = mat('peaks', '#3e5673'),
    haze = mat('mist', '#70889f')
  type P = [number, number, number]
  function ball(color: string, p: P, d: P) {
    return add('sphere', color, p, d)
  }
  const craft = ball(ember, [-67.5, 0, 28], [8, 8, 9])
  const children = [
    ball(milk, [0, 0, 0], [8.14, 8.14, 4.1]),
    add('cylinder', gold, [0, 0, -4], [3, 3, 1.6]),
    box(gold, [0, 0, -6], [3, 3, 2], 0.5),
    box(night, [0, 0, -5.45], [3.3, 3.3, 0.55], 0.2),
    ball(gold, [0, 0, 4.4], [1.8, 1.8, 1]),
  ]
  for (let i = 0; i < 8; i++) {
    const t = (i * Math.PI) / 4
    children.push(
      ball(i % 2 ? milk : ember, [1.65 * Math.cos(t), 1.65 * Math.sin(t), 0], [5.3, 5.3, 8.7]),
    )
  }
  const entities: Record<string, { sensor: { radius: number } }> = {}
  const rules: unknown[] = []
  for (const x of [-45, 0, 45]) {
    const star = add('box', gold, [x, 0, 33.625], [4, 2, 4], [14, 45, 12])
    entities[star] = { sensor: { radius: 4.6 } }
    rules.push({
      on: { type: 'enter', entity: star },
      once: true,
      actions: [
        { type: 'score', amount: 1 },
        { type: 'enable', target: star, value: false },
      ],
    })
    for (const s of [-1, 1])
      for (const d of [4.3, 6]) ball(milk, [x + s * d, 0, 33.625], [0.7, 0.7, 0.7])
  }
  for (const x of [-27, 18]) {
    // Timing cues lie under the trajectory at the start of each lift.
    add('cylinder', night, [x, 0, 5], [5, 5, 16])
    for (const z of [3, 8, 12.8]) add('cylinder', milk, [x, 0, z], [5.1, 5.1, 2])
    add('cylinder', night, [x, 0, 14.2], [6.5, 6.5, 1])
    add('cylinder', jade, [x, 0, 16], [4.6, 4.6, 3])
    add('cone', pine, [x, 0, 19], [7, 7, 3])
    for (const z of [22, 25, 28]) ball(jade, [x, 0.5, z], [1.3, 1.3, 1.3])
  }
  box(water, [0, 35, -35], [420, 168, 67], 1)
  for (let i = 0; i < 36; i++) {
    const x = 100 * Math.sin(i * 21.8),
      z = -5 - ((i * 19) % 27)
    ball(i % 3 ? slate : haze, [x, -49, z], [4 + (i % 5) * 3, 0.35, 0.5])
  }
  for (let i = -8; i <= 8; i++) {
    const x = i * 14
    const h = 10 + 9 * (1 + Math.cos(i * 4.1))
    add('cone', slate, [x, 45, h / 2 - 5], [42, 32, h])
    add('cone', haze, [x + 5, 69, h / 2], [52, 46, h + 8])
    add('cone', night, [x, 21, 0], [24, 16, 22 + 10 * Math.sin(i * 8)])
    for (let k = 0; k < 3; k++)
      add('cone', pine, [x + k * 3, 12, 2], [7, 7, 7 + 6 * Math.cos(i + k) ** 2])
  }
  ball(milk, [31, 92, 48], [29, 3, 29])
  for (let i = 0; i < 45; i++) {
    const x = Math.sin(i * 17.15) * 95,
      z = 48 + Math.cos(i * 4) * 22
    if (Math.hypot(x - 31, z - 48) < 16) continue
    const d = i % 4 === 0 ? 0.85 : 0.42
    ball(milk, [x, 80, z], [d, d, d])
  }
  light([-60, -65, 110], 80, 24000)
  light([55, 48, 110], 60, 18000, '#ffc076')
  const project = scene([0, -230, 43], [0, 0, 28], 114)
  for (const id of children) project.parts![id].parent = craft
  rules.push(
    {
      on: { type: 'action' },
      actions: [{ type: 'force', target: craft, newtons: [0, 0, 0.01], ticks: 36 }],
    },
    { on: { type: 'timer', ticks: 540 }, actions: [{ type: 'finish', status: 'lost' }] },
  )
  return evaluate({
    ...project,
    physics: {
      backend,
      gravity: [0, 0, -30],
      dt: 1 / 120,
      bodies: { [craft]: { type: 'dynamic', shape: 'sphere', mass: 0.1, velocity: [30, 0, 15] } },
      forces: [{ target: craft, newtons: [0, 0, 0.001], start: 1, end: 540 }],
    },
    game: {
      mode: 'sandbox',
      instructions:
        'Collect three gold diamonds. Tap Space or Action as the balloon passes each green beacon.',
      player: craft,
      goal: 3,
      entities,
      rules,
    },
  })
}
