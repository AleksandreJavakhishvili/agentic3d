import { createSession, hz, type SimulatorConfig } from './session.js'

// One policy decision every 0.1 seconds. Reward is the mean over the interval.
// Observations use the simulated sensors. Scoring uses privileged world state.
export function createHoverEpisode(
  bytes: Uint8Array<ArrayBuffer>,
  config: SimulatorConfig,
  seconds = 10,
) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600)
    throw RangeError('Episode duration must be 1 to 600 seconds')
  const session = createSession(bytes, config)
  const s = session.state
  const observe = () => [
    s[24] - config.start[0],
    s[25] - config.start[1],
    s[26] - config.start[2],
    ...s.slice(21, 24),
    ...s.slice(27, 30),
    s[17] / config.batteryWh,
  ]
  let done = false
  function reset() {
    session.reset()
    done = false
    return observe()
  }
  function step(action: number[]) {
    if (done) throw Error('Reset before stepping a finished episode')
    let sum = 0,
      terminated = false
    for (let i = 0; i < hz / 10; i++) {
      session.step(action)
      const distance = Math.hypot(s[0] - config.start[0], s[1] - config.start[1], s[2] - config.start[2])
      terminated = !!s[19] || s[17] <= 0 || distance > 10
      sum += 1 / (1 + distance ** 2)
      if (terminated) break
    }
    const truncated = !terminated && s[18] >= seconds * hz
    done = terminated || truncated
    return {
      observation: observe(),
      reward: terminated ? -1 : sum / (hz / 10),
      terminated,
      truncated,
      tick: s[18],
    }
  }
  return { reset, step }
}
