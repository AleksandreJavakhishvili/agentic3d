import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const binary =
  fileURLToPath(new URL('../native-agent/target/release/agentic3d', import.meta.url)) +
  (process.platform === 'win32' ? '.exe' : '')

export function run(home, tool, args, executable = binary) {
  return JSON.parse(
    execFileSync(executable, [tool, '-'], {
      env: { ...process.env, AGENTIC3D_HOME: home },
      input: JSON.stringify(args),
      encoding: 'utf8',
    }),
  )
}

// Only historical delivery replays can opt into a pinned renderer.
export const replayBinary = process.env.AGENTIC3D_REPLAY || binary
export const replayRun = (home, tool, args) => run(home, tool, args, replayBinary)
