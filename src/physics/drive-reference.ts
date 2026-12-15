import type { LoadCommand } from './push.js'
import type { referenceLoads } from './reference-loads.js'
export type Peak = { tick: number; expected: number; actual: number; absoluteError: number }

// Integrate from the start of each constant command and load. The motor
// saturates outside [target - cap/damping, target + cap/damping].
function driveResponse(
  position: number,
  speed: number,
  seconds: number,
  target: number,
  damping: number,
  cap: number,
  load: number,
) {
  function coast(t: number, a: number) {
    position += t * (speed + 0.5 * a * t)
    speed += a * t
    seconds -= t
  }
  const error = target - speed
  const excess = Math.abs(error) - cap / damping
  if (excess >= 0) {
    const sign = Math.sign(error)
    const acceleration = load + sign * cap
    // A load opposing the saturated motor can prevent re-entry forever.
    coast(
      sign * acceleration > 0 ? Math.min(seconds, excess / (sign * acceleration)) : seconds,
      acceleration,
    )
    if (!seconds) return { position, speed }
  }
  // If the equilibrium lies beyond the motor's authority, find the
  // time to the opposite speed boundary before continuing at the cap.
  let t = seconds
  if (Math.abs(load) > cap) {
    const distance = cap - Math.sign(load) * damping * (speed - target)
    t = Math.min(t, Math.log1p(Math.max(0, distance) / (Math.abs(load) - cap)) / damping)
  }
  const z = damping * t
  const gain = -Math.expm1(-z)
  const acceleration = load + damping * (target - speed)
  const integral = z < 1e-4 ? 0.5 - z / 6 + (z * z) / 24 : (1 - gain / z) / z
  position += t * (speed + acceleration * t * integral)
  speed += acceleration * (z ? gain / damping : t)
  seconds -= t
  if (seconds > 0) coast(seconds, load - Math.sign(load) * cap)
  return { position, speed }
}

export function peak(
  old: Peak | null,
  tick: number,
  expected: number,
  actual: number,
  absoluteError = Math.abs(expected - actual),
) {
  if (!Number.isFinite(absoluteError)) throw Error('Invalid motor reading at tick ' + tick)
  return old && old.absoluteError >= absoluteError ? old : { tick, expected, actual, absoluteError }
}

// Independent adaptive RK4 for gravity or applied moments that vary with angle.
// Compare one step with two half steps and bound the work on stiff inputs.
function rotatingDrive(
  position: number,
  speed: number,
  dt: number,
  target: number,
  damping: number,
  cap: number,
  load: { acceleration: number; cosine: number; sine: number },
  budget: { remaining: number },
) {
  const acceleration = (x: number, v: number) =>
    load.acceleration +
    load.cosine * Math.cos(x) +
    load.sine * Math.sin(x) +
    Math.max(-cap, Math.min(cap, damping * (target - v)))
  function step(x: number, v: number, h: number) {
    const a = acceleration(x, v)
    const v2 = v + (a * h) / 2
    const b = acceleration(x + (v * h) / 2, v2)
    const v3 = v + (b * h) / 2
    const c = acceleration(x + (v2 * h) / 2, v3)
    const v4 = v + c * h
    const d = acceleration(x + v3 * h, v4)
    return {
      position: x + (h * (v + 2 * v2 + 2 * v3 + v4)) / 6,
      speed: v + (h * (a + 2 * b + 2 * c + d)) / 6,
    }
  }
  function advance(x: number, v: number, h: number, depth: number): { position: number; speed: number } {
    if (--budget.remaining < 0 || depth > 32)
      throw Error('Hinge reference integration budget exceeded. Reduce load, damping or duration.')
    const whole = step(x, v, h)
    const half = step(x, v, h / 2)
    const fine = step(half.position, half.speed, h / 2)
    if (
      h * Math.max(Math.abs(v), Math.abs(half.speed), Math.abs(fine.speed)) <= 0.25 &&
      Math.abs(fine.position - whole.position) <= 1e-11 &&
      Math.abs(fine.speed - whole.speed) <= 1e-11 * (1 + Math.abs(fine.speed))
    )
      return fine
    const mid = advance(x, v, h / 2, depth + 1)
    return advance(mid.position, mid.speed, h / 2, depth + 1)
  }
  return advance(position, speed, dt, 0)
}

type State = { position: number; speed: number }
export function driveReference(
  joint: string,
  dt: number,
  motor: { velocity: number; damping: number },
  cap: number,
  schedule?: ReturnType<typeof referenceLoads>,
) {
  const budget = { remaining: 1000000 }
  let origin: State | undefined, previous: State | undefined
  let samples = 0,
    segmentTick = 0,
    changes = 0,
    target = motor.velocity
  let acceleration = 0,
    loadChanges = 0,
    impulseTicks = 0,
    numericalTicks = 0
  return {
    onLoadCommand: schedule ? (command: LoadCommand) => schedule.input(samples + 1, command) : undefined,
    onMotorTarget(name: string, value: number) {
      if (name !== joint || value === target) return
      target = value
      changes++
      origin = previous
      segmentTick = samples
    },
    advance(tick: number, position: number, speed: number) {
      origin ??= { position, speed }
      const start = previous ?? origin
      const prior = start.position
      const load = schedule?.at(tick, prior)
      if (load && (load.kick !== 0 || load.acceleration !== acceleration)) {
        if (load.kick !== 0) impulseTicks++
        if (load.acceleration !== acceleration) loadChanges++
        acceleration = load.acceleration
        origin = { position: prior, speed: start.speed + load.kick }
        segmentTick = tick - 1
      }
      if (load && (load.cosine || load.sine)) {
        numericalTicks++
        previous = rotatingDrive(
          prior,
          start.speed + load.kick,
          dt,
          target,
          motor.damping,
          cap,
          load,
          budget,
        )
        origin = previous
        segmentTick = tick
      } else {
        previous = driveResponse(
          origin.position,
          origin.speed,
          (tick - segmentTick) * dt,
          target,
          motor.damping,
          cap,
          acceleration,
        )
      }
      samples = tick
      return { prior, ...previous }
    },
    summary() {
      return { samples, changes, loadChanges, impulseTicks, numericalTicks }
    },
  }
}
