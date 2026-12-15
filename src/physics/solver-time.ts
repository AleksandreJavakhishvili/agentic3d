// Zero-based integration index and normalized time in this substep.
export function solverTime(index: number, substeps: number, dt: number, within: number) {
  const local = index % substeps
  return {
    tick: Math.floor(index / substeps) + 1,
    substep: local + 1,
    fraction: (local + within) / substeps,
    seconds: (index + within) * dt,
  }
}
