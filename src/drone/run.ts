import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { offlineScript } from '../offline.js'
import { native, wasmFile } from '../portable/files.js'
import { exportDirectory } from '../workspace.js'
import type { Scene } from '../types.js'
import {
  configSchema,
  controlsSchema,
  droneSchema,
  totalTicks,
  weatherShape,
  type Scenario,
} from './scenario.js'
import { flightModule, packConfig, hz, stateSize } from './session.js'

const engine = z.enum(['native', 'wasm']).default('native')
export const flightShape = { config: configSchema.optional(), inputs: controlsSchema.optional() }
export const runShape = { ...flightShape, engine, stride: z.int().min(1).max(72000).default(120) }
export const sweepShape = {
  report: z.boolean().default(false),
  ...flightShape,
  engine,
  cases: z.array(z.strictObject(weatherShape)).min(1).max(256),
}
type Entry = { scene: Scene; revision: number }
function scenario({ scene }: Entry, options: z.output<z.ZodObject<typeof flightShape>>) {
  return droneSchema.parse({
    config: options.config ?? scene.drone?.config ?? { physics: { model: 'enhanced' } },
    inputs: options.inputs ?? scene.drone?.inputs,
  })
}
function requireBuild(file: string) {
  if (!existsSync(file))
    throw Error('Missing flight kernel. Run npm run core:build in the repository root.')
  return file
}

function nativeRuns(packets: number[][], length: number) {
  const input = packets.map((packet) => {
    const buffer = Buffer.alloc(4 + 8 * packet.length)
    buffer.writeUInt32LE(packet.length)
    packet.forEach((v, i) => buffer.writeDoubleLE(v, 4 + i * 8))
    return buffer
  })
  const expected = 8 * length * packets.length
  const result = spawnSync(requireBuild(native), ['flight-v2'], {
    input: Buffer.concat(input),
    maxBuffer: expected + 65536,
    timeout: 60000,
  })
  if (result.error) throw result.error
  if (result.status !== 0 || result.stdout.length !== expected)
    throw Error('Flight runner failed. Rebuild with npm run core:build. ' + result.stderr)
  return packets.map((_, i) =>
    Float64Array.from({ length }, (_, j) => result.stdout.readDoubleLE(8 * (i * length + j))),
  )
}

export function telemetry(s: Float64Array) {
  const xyz = (at: number) => Array.from(s.subarray(at, at + 3))
  return {
    tick: s[18],
    time: s[18] / hz,
    position: xyz(0),
    velocity: xyz(3),
    orientation: Array.from(s.subarray(6, 10)),
    angularVelocity: xyz(10),
    motors: Array.from(s.subarray(13, 17)),
    remainingWh: s[17],
    watts: s[30],
    volts: s[32],
    amps: s[33],
    wind: xyz(34),
    groundGain: s[37],
    contact: !!s[19],
    contacts: s[20],
    accelerometer: xyz(21),
    gps: xyz(24),
    gyro: xyz(27),
  }
}

function simulate(
  configs: Scenario['config'][],
  inputs: Scenario['inputs'],
  stride: number,
  backend: z.output<typeof engine>,
) {
  const segments = inputs.length ? inputs : [{ ticks: 1200, right: 0, forward: 0, climb: 0, yaw: 0 }]
  const ticks = totalTicks(segments)
  const count = stride ? 1 + Math.ceil(ticks / stride) : 1
  if (count > 1024) throw Error('Increase stride to return at most 1024 samples')
  if (ticks * configs.length > 2000000 || segments.length * configs.length > 700000)
    throw Error('Split the sweep into smaller batches')
  const axes = segments.flatMap((i) => [i.ticks, i.right, i.forward, i.climb, i.yaw])
  const packets = configs.map((c) => {
    const config = packConfig(c)
    return [config.length, stride, ...config].concat(axes)
  })
  const length = 4 + stateSize * count
  let outputs: Float64Array[]
  if (backend === 'native') outputs = nativeRuns(packets, length)
  else {
    const mod = flightModule(readFileSync(requireBuild(wasmFile)))
    outputs = packets.map((packet) => {
      mod.write(packet)
      return mod.read(mod.run(), length).slice()
    })
  }
  return outputs.map((log, i) => {
    const samples = Array.from({ length: count }, (_, j) => telemetry(log.subarray(4 + j * stateSize)))
    const last = samples.at(-1)!
    return {
      summary: {
        ticks,
        seconds: ticks / hz,
        peakAltitude: log[0],
        peakSpeed: log[1],
        altitudeRms: log[2],
        distance: log[3],
        energyWh: configs[i].batteryWh - last.remainingWh,
        contacts: last.contacts,
        finalPosition: last.position,
      },
      samples,
    }
  })
}

export function fly(entry: Entry, options: z.output<z.ZodObject<typeof runShape>>) {
  const { config, inputs } = scenario(entry, options)
  return {
    revision: entry.revision,
    engine: options.engine,
    hz,
    ...simulate([config], inputs, options.stride, options.engine)[0],
  }
}

export async function sweep(entry: Entry, options: z.output<z.ZodObject<typeof sweepShape>>) {
  const { config, inputs } = scenario(entry, options)
  const runs = simulate(
    options.cases.map((weather) => ({ ...config, ...weather })),
    inputs,
    0,
    options.engine,
  )
  const data = {
    revision: entry.revision,
    engine: options.engine,
    hz,
    results: runs.map(({ summary }, i) => ({ weather: options.cases[i], ...summary })),
  }
  if (!options.report) return { ...data, html: undefined }
  const html = join(await exportDirectory(entry.revision), 'weather.html')
  const template = await readFile(new URL('./weather.html', import.meta.url), 'utf8')
  await writeFile(
    html,
    template.replace('__WEATHER__', () => JSON.stringify({ ...data, config, inputs })),
  )
  return { ...data, html }
}

export async function packageDrone(entry: Entry, options: z.output<z.ZodObject<typeof flightShape>>) {
  const { config, inputs } = scenario(entry, options)
  const wasm = await readFile(requireBuild(wasmFile))
  flightModule(wasm)
  const script = await offlineScript(new URL('./player.ts', import.meta.url), {
    __CONFIG__: JSON.stringify(config),
    __INPUTS__: JSON.stringify(inputs),
    __WASM__: JSON.stringify(wasm.toString('base64')),
  })
  const template = await readFile(new URL('./player.html', import.meta.url), 'utf8')
  const html = join(await exportDirectory(entry.revision), 'index.html')
  await writeFile(
    html,
    template.replace('<!-- player -->', () => '<script>' + script + '</script>'),
  )
  return { html, revision: entry.revision, hz, recordedTicks: totalTicks(inputs) }
}
