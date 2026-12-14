import type { Scenario } from './scenario.js'

export type SimulatorConfig = Scenario['config']
export const hz = 120
export const stateSize = 40
export function packConfig(c: SimulatorConfig) {
  const p = c.physics
  return [
    c.massKg,
    c.batteryWh,
    ...c.wind,
    c.gust,
    c.seed,
    ...c.start,
    Number(p.model === 'enhanced'),
    p.airDensity,
    p.friction,
    p.restitution,
    p.motorLag,
    p.resistance,
    p.noiseScale,
    p.gpsTicks,
    p.shear,
    ...c.boxes.flat(),
  ]
}

export function flightModule(bytes: Uint8Array<ArrayBuffer>) {
  const {
    memory,
    flight_buffer_v2: buffer,
    flight_tick_v2: tick,
    flight_run_v2: run,
  } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof buffer !== 'function' ||
    typeof tick !== 'function' ||
    typeof run !== 'function'
  )
    throw Error('Missing flight ABI v2. Rebuild with npm run core:build')
  const write = (data: number[]) => {
    const ptr = buffer(data.length)
    if (!ptr) throw Error('Invalid flight buffer size')
    new Float64Array(memory.buffer, ptr, data.length).set(data)
    return ptr
  }
  const read = (ptr: number, size: number) => {
    if (!ptr) throw Error('Flight kernel rejected input')
    return new Float64Array(memory.buffer, ptr, size)
  }
  return { memory, write, read, tick, run }
}

export function createSession(bytes: Uint8Array<ArrayBuffer>, config: SimulatorConfig) {
  const { memory, write, read, tick } = flightModule(bytes)
  const values = packConfig(config)
  const controls = write([...values, 0, 0, 0, 0]) + values.length * 8
  const state = new Float64Array(stateSize)
  let ptr = 0
  function reset() {
    ptr = tick(1)
    state.set(read(ptr, stateSize))
  }
  function step(control: number[]) {
    if (control.length !== 4 || control.some((v) => !Number.isFinite(v) || Math.abs(v) > 1))
      throw RangeError('Expected four normalized axes')
    new Float64Array(memory.buffer, controls, 4).set(control)
    ptr = tick(0)
    state.set(read(ptr, stateSize))
  }
  reset()
  // Fleet constraints are applied after the individual body's integration.
  function applyContact(position: number[], velocity: number[]) {
    if (
      position.length !== 3 ||
      velocity.length !== 3 ||
      ![...position, ...velocity].every(Number.isFinite)
    )
      throw Error('Invalid contact state')
    state.set(position)
    state.set(velocity, 3)
    read(ptr, stateSize).set(state.subarray(0, 6))
  }
  return { state, step, reset, applyContact }
}
