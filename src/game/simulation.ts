export type Rect = { left: number; right: number; bottom: number; top: number }
type Trigger = Rect & { id: string; x: number; y: number }
export type Level = {
  floor: string
  player: string
  spawn: { x: number; y: number }
  limits: Rect
  walls: Rect[]
  targets: Trigger[]
  switches: Trigger[]
  checkpoints: Trigger[]
  hazards: Trigger[]
  doors: (Rect & { id: string; switches: string[] })[]
  speed: number
}

export function inside(r: Rect, x: number, y: number) {
  return x > r.left && x < r.right && y > r.bottom && y < r.top
}

export const hz = 60
export function start(level: Level) {
  const collected = new Set<string>()
  const activated = new Set<string>()
  const opened = new Set<string>()
  let walls = [...level.walls, ...level.doors]
  const state = {
    ...level.spawn,
    ticks: 0,
    won: false,
    collected,
    activated,
    opened,
    checkpoints: [] as string[],
    failures: 0,
  }
  function step(x: number, y: number) {
    if (state.won) return
    state.ticks++
    const distance = level.speed / hz / Math.max(1, Math.hypot(x, y))
    const { left, right, bottom, top } = level.limits
    let nextX = Math.max(left, Math.min(right, state.x + x * distance))
    let nextY = Math.max(bottom, Math.min(top, state.y + y * distance))
    // Walls are expanded by the player's half extents. Resolve X first to slide along edges.
    for (const wall of walls) {
      if (inside(wall, nextX, state.y)) nextX = x > 0 ? wall.left : wall.right
    }
    for (const wall of walls) {
      if (inside(wall, nextX, nextY)) nextY = y > 0 ? wall.bottom : wall.top
    }
    const touching = (r: Rect) => inside(r, nextX, nextY)
    if (level.hazards.some(touching)) {
      const retry = level.checkpoints[state.checkpoints.length - 1] ?? level.spawn
      state.x = retry.x
      state.y = retry.y
      state.failures++
      return
    }
    state.x = nextX
    state.y = nextY
    const before = activated.size
    for (const pad of level.switches) if (touching(pad)) activated.add(pad.id)
    if (activated.size !== before) {
      for (const door of level.doors)
        if (door.switches.every((id) => activated.has(id))) opened.add(door.id)
      walls = [...level.walls, ...level.doors.filter((d) => !opened.has(d.id))]
    }
    const next = level.checkpoints[state.checkpoints.length]
    if (next && touching(next)) state.checkpoints.push(next.id)
    for (const target of level.targets) if (touching(target)) collected.add(target.id)
    state.won =
      collected.size === level.targets.length && state.checkpoints.length === level.checkpoints.length
  }
  return { state, step }
}
