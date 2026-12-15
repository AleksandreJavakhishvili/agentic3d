// Integrate v' = load + clamp(damping * (target - v), -cap, cap)
// for constant projected loads. Speed is monotone, so there can be at
// most one initial capped phase, one exponential phase and one final cap.
export function velocityDrive(h: number, error: number, damping: number, load: number, cap: number) {
  let remaining = h,
    leading = 0,
    trailing = 0
  let demand = damping * error
  let delta = 0
  let distance = 0
  function constant(duration: number, effort: number) {
    const kick = duration * (load + effort)
    distance += duration * (delta + kick / 2)
    delta += kick
    remaining -= duration
  }
  if (Math.abs(demand) >= cap) {
    const effort = Math.sign(demand) * cap
    const acceleration = load + effort
    const duration =
      effort * acceleration > 0 ? Math.min(h, (demand - effort) / (damping * acceleration)) : h
    leading = duration
    constant(duration, effort)
    demand = effort
  }
  if (remaining > 0) {
    const acceleration = demand + load
    // A load stronger than the drive can carry it into the opposite cap.
    const end = -Math.sign(load) * cap
    const duration =
      Math.abs(load) > cap
        ? Math.min(remaining, Math.log1p((demand - end) / (load + end)) / damping)
        : remaining
    const z = damping * duration
    const response = -Math.expm1(-z)
    const mean = z < 1e-4 ? 0.5 - z / 6 + (z * z) / 24 : (z - response) / (z * z)
    distance += duration * (delta + acceleration * duration * mean)
    delta += acceleration * (z ? response / damping : duration)
    remaining -= duration
    trailing = remaining
    if (remaining > 0) constant(remaining, end)
  }
  // The integrator already includes the external kick and its drift.
  const limit = cap * h
  const external = load * h
  return {
    leading,
    trailing,
    impulse: Math.max(-limit, Math.min(limit, delta - external)),
    drift: Math.max(-limit / 2, Math.min(limit / 2, distance / h - external / 2)),
  }
}
