export type Peak = { tick: number; expected: number; actual: number; absoluteError: number }

// Integrate from the start of each constant command and load. The motor
// saturates outside [target - cap/damping, target + cap/damping].
export function driveResponse(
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
