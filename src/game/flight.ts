import { hz } from './simulation.js'
export const corridor = { halfWidth: 18, bottom: 2, top: 17, acceleration: 0.38 }
export type Course = {
  player: string
  spawn: number[]
  speed: number
  goal: number
  gates: { id: string; x: number; y: number; z: number; radius: number }[]
}
export function flight(course: Course) {
  const [x, y, z] = course.spawn
  const state = {
    x,
    y,
    z,
    vx: 0,
    vz: 0,
    ticks: 0,
    passed: 0,
    hits: 0,
    score: 0,
    streak: 0,
    bestStreak: 0,
    finished: false,
    won: false,
    last: 0,
  }
  const last = course.gates.at(-1)!
  function step(horizontal: number, vertical: number) {
    if (state.finished) return
    const s = state
    s.ticks++
    const speed = course.speed * (1 + (corridor.acceleration * s.passed) / course.gates.length)
    const d = speed / hz
    const prevX = s.x,
      prevZ = s.z
    s.vx += (horizontal * course.speed * 0.52 - s.vx) * 0.14
    s.vz += (vertical * course.speed * 0.39 - s.vz) * 0.14
    s.x = Math.min(corridor.halfWidth, Math.max(-corridor.halfWidth, s.x + s.vx / hz))
    s.z = Math.min(corridor.top, Math.max(corridor.bottom, s.z + s.vz / hz))
    const gate = course.gates[s.passed]
    if (gate && gate.y <= s.y + d) {
      // Evaluate the plane's center at the exact crossing between simulation steps.
      const t = (gate.y - s.y) / d
      const r =
        Math.hypot(prevX + (s.x - prevX) * t - gate.x, prevZ + (s.z - prevZ) * t - gate.z) / gate.radius
      s.passed++
      if (r <= 1) {
        s.hits++
        s.streak++
        s.bestStreak = Math.max(s.bestStreak, s.streak)
        s.last = (r < 0.36 ? 150 : 100) * Math.min(5, s.streak)
        s.score += s.last
      } else {
        s.streak = 0
        s.last = 0
      }
    }
    s.y += d
    if (s.y >= last.y + course.speed * 0.6) {
      s.finished = true
      s.won = s.hits >= course.goal
    }
  }
  return { state, step }
}
