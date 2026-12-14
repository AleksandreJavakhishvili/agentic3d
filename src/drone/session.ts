import type { Scenario } from './scenario.js'

export type SimulatorConfig = Scenario['config']
export const hz = 120
export const stateSize = 32
export function packConfig(c: SimulatorConfig) {
  return [c.massKg, c.batteryWh, ...c.wind, c.gust, c.seed, ...c.start, ...c.boxes.flat()]
}

export function flightModule(bytes: Uint8Array<ArrayBuffer>) {
  const {
    memory,
    flight_buffer_v1: buffer,
    flight_tick_v1: tick,
    flight_run_v1: run,
  } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof buffer !== 'function' ||
    typeof tick !== 'function' ||
    typeof run !== 'function'
  )
    throw Error('Missing flight ABI v1. Rebuild with npm run core:build')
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
  function reset() {
    state.set(read(tick(1), stateSize))
  }
  function step(control: number[]) {
    if (control.length !== 4 || control.some((v) => !Number.isFinite(v) || Math.abs(v) > 1))
      throw RangeError('Expected four normalized axes')
    new Float64Array(memory.buffer, controls, 4).set(control)
    state.set(read(tick(0), stateSize))
  }
  reset()
  return { state, step, reset }
}
