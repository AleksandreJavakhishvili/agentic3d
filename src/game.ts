import { sandboxSchema, validateSandbox } from './game/rules.js'
import { replay } from './game/session.js'
import { corridor, flight, type Course } from './game/flight.js'
import { z } from 'zod'
import { exportDirectory, root } from './workspace.js'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inventory } from './inspect.js'
import type { Frame } from './types.js'
import { hz, inside, start, type Level } from './game/simulation.js'

const object = z.string().min(1).max(64)
const collectionSchema = z.strictObject({
  floor: object,
  player: object,
  pickups: z.array(object).min(1).max(128),
  obstacles: z.array(object).max(256).default([]),
  doors: z
    .array(
      z.strictObject({
        object,
        switches: z.array(object).min(1).max(32).describe('Touch every listed switch to open this door'),
      }),
    )
    .max(64)
    .default([]),
  checkpoints: z.array(object).max(128).default([]).describe('Required in order, also retry positions'),
  hazards: z.array(object).max(128).default([]).describe('Return to the latest checkpoint or spawn'),
  speed: z.number().positive().max(10000).describe('Millimetres per second'),
})
const flightSchema = z.strictObject({
  mode: z.literal('flight'),
  player: object,
  gates: z.array(object).min(1).max(96),
  goal: z.int().min(1),
  speed: z.number().min(1).max(100),
})
export const gameSchema = z.union([collectionSchema, flightSchema, sandboxSchema])
function course(frame: Frame): Course {
  const { player, gates, speed, goal } = flightSchema.parse(frame.scene.game)
  if (goal > gates.length || new Set([player, ...gates]).size !== gates.length + 1)
    throw Error('Invalid flight goal or duplicate gate')
  function pose(id: string) {
    const obj = frame.model.objects[id]
    if (!Object.hasOwn(frame.model.objects, id)) throw Error('Unknown flight object ' + id)
    const [x, y, z] = obj.matrix.slice(12, 15)
    if (Math.abs(x) > corridor.halfWidth || z < corridor.bottom || z > corridor.top)
      throw Error('Outside flight corridor ' + id)
    return { x, y, z, obj }
  }
  const { x, y, z } = pose(player)
  let prev = y
  const rings = gates.map((id) => {
    const { x, y, z, obj } = pose(id)
    if (y - prev < (speed * (1 + corridor.acceleration)) / hz)
      throw Error('Flight gates must be spaced in ascending Y order')
    prev = y
    const box = inventory({ meshes: frame.model.meshes, objects: { [id]: obj } }, 0, 1).objects[0].bounds
    const radius = Math.min(box.max[0] - box.min[0], box.max[2] - box.min[2]) / 2
    const diameter = Math.max(box.max[0] - box.min[0], box.max[2] - box.min[2])
    if (radius <= 0 || diameter > radius * 2.02 || box.max[1] - box.min[1] > radius * 0.5)
      throw Error('Expected circular gate facing along Y: ' + id)
    return { id, x, y, z, radius }
  })
  return { player, spawn: [x, y, z], gates: rings, goal, speed }
}
function isSandbox(frame: Frame) {
  const g = frame.scene.game
  return g && 'mode' in g && g.mode === 'sandbox'
}
function isFlight(frame: Frame) {
  const game = frame.scene.game
  return game && 'mode' in game && game.mode === 'flight'
}
const axis = z.number().min(-1).max(1)
export const inputSchema = z
  .array(
    z.strictObject({
      x: axis,
      y: axis,
      action: z.boolean().optional(),
      ticks: z.number().int().min(1).max(600),
    }),
  )
  .max(120)

function level(frame: Frame): Level {
  if (!frame.scene.game) throw Error('Scene has no game settings')
  const game = collectionSchema.parse(frame.scene.game)
  const objects = new Map(inventory(frame.model, 0, Infinity).objects.map((o) => [o.name, o.bounds]))
  const seen = new Set<string>()
  function bounds(id: string) {
    const box = objects.get(id)
    if (!box) throw Error('Unknown game object ' + id)
    if (seen.has(id)) throw Error('Duplicate game object ' + id)
    seen.add(id)
    return box
  }
  const floor = bounds(game.floor),
    player = bounds(game.player)
  const halfWidth = (player.max[0] - player.min[0]) / 2,
    halfHeight = (player.max[1] - player.min[1]) / 2
  // No step can cross even a zero-thickness wall expanded by the player footprint.
  if (game.speed / hz > Math.min(halfWidth, halfHeight))
    throw Error('Game speed too high for player size')
  const limits = {
    left: floor.min[0] + halfWidth,
    right: floor.max[0] - halfWidth,
    bottom: floor.min[1] + halfHeight,
    top: floor.max[1] - halfHeight,
  }
  const spawn = { x: player.min[0] + halfWidth, y: player.min[1] + halfHeight }
  function check(x: number, y: number, id: string) {
    if (x < limits.left || x > limits.right || y < limits.bottom || y > limits.top)
      throw Error('Outside playable floor: ' + id)
  }
  check(spawn.x, spawn.y, game.player)
  function expanded(id: string) {
    const { min, max } = bounds(id)
    const rect = {
      id,
      left: min[0] - halfWidth,
      right: max[0] + halfWidth,
      bottom: min[1] - halfHeight,
      top: max[1] + halfHeight,
    }
    if (inside(rect, spawn.x, spawn.y)) throw Error('Player overlaps ' + id)
    return rect
  }
  const walls = game.obstacles.map(expanded)
  const doors = game.doors.map(({ object, switches }) => {
    if (new Set(switches).size !== switches.length) throw Error('Duplicate switch for ' + object)
    return { ...expanded(object), switches }
  })
  const solids = [...walls, ...doors]
  function trigger(id: string, role: string) {
    const rect = expanded(id)
    const x = (rect.left + rect.right) / 2,
      y = (rect.bottom + rect.top) / 2
    check(x, y, id)
    if (solids.some((w) => inside(w, x, y))) throw Error('Blocked ' + role + ' ' + id)
    return { ...rect, x, y }
  }
  const hazards = game.hazards.map((id) => trigger(id, 'hazard'))
  solids.push(...hazards)
  const switches = [...new Set(doors.flatMap((d) => d.switches))].map((id) => trigger(id, 'switch'))
  const checkpoints = game.checkpoints.map((id) => trigger(id, 'checkpoint'))
  const targets = game.pickups.map((id) => trigger(id, 'pickup'))
  return {
    floor: game.floor,
    player: game.player,
    limits,
    spawn,
    walls,
    targets,
    doors,
    switches,
    checkpoints,
    hazards,
    speed: game.speed,
  }
}

export function validateGame(frame: Frame): void {
  if (isSandbox(frame)) validateSandbox(frame)
  else if (isFlight(frame)) course(frame)
  else if (frame.scene.game !== undefined) level(frame)
}

export function playGame(frame: Frame, inputs: z.input<typeof inputSchema>): unknown {
  if (isSandbox(frame)) return replay(frame, inputSchema.parse(inputs))
  if (isFlight(frame)) {
    const config = course(frame)
    const run = flight(config)
    for (const { x, y, ticks } of inputSchema.parse(inputs)) {
      for (let i = 0; i < ticks && !run.state.finished; i++) run.step(x, y)
    }
    return {
      ...run.state,
      goal: config.goal,
      total: config.gates.length,
      next: config.gates[run.state.passed] ?? null,
    }
  }
  const config = level(frame)
  const simulation = start(config)
  for (const { x, y, ticks } of inputSchema.parse(inputs)) {
    for (let i = 0; i < ticks && !simulation.state.won; i++) simulation.step(x, y)
  }
  const { collected, activated, opened, ...state } = simulation.state
  return {
    ...state,
    activated: [...activated],
    opened: [...opened],
    checkpointTotal: config.checkpoints.length,
    collected: [...collected],
    total: config.targets.length,
  }
}

export async function packageGame(frame: Frame, revision: number): Promise<{ html: string }> {
  const flying = isFlight(frame)
  const sandbox = isSandbox(frame)
  if (sandbox) validateSandbox(frame)
  const entry = sandbox ? 'sandbox-browser' : flying ? 'pilot' : 'browser'
  const template = sandbox ? 'sandbox' : flying ? 'flight' : 'page'
  const data = JSON.stringify({
    frame,
    level: sandbox ? undefined : flying ? course(frame) : level(frame),
    revision,
  }).replaceAll('<', '\\u003c')
  const { build } = await import('vite')
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    envFile: false,
    logLevel: 'silent',
    define: { __EXPLORATIUM_NATIVE_ONLY__: JSON.stringify(frame.scene.physics?.backend === 'native') },
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('./game/' + entry + '.ts', import.meta.url)),
        formats: ['iife'],
        name: 'Game',
      },
      minify: 'oxc',
    },
  })
  const bundle = Array.isArray(result) ? result[0] : result
  if (!('output' in bundle) || bundle.output.length !== 1 || bundle.output[0].type !== 'chunk')
    throw Error('Expected one game bundle')
  const script = bundle.output[0].code.replace(/<\/script/gi, '<\\/script')
  const page = await readFile(new URL('./game/' + template + '.html', import.meta.url), 'utf8')
  const folder = await exportDirectory(revision)
  const html = join(folder, 'index.html')
  const scripts = `<script type="application/json" id="data">${data}</script><script>${script}</script>`
  await writeFile(
    html,
    page.replace('<!-- game -->', () => scripts),
  )
  return { html }
}
