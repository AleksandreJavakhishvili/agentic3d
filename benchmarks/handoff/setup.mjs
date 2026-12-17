import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { binary, run } from '../native-cli.mjs'
import { inputs, nearest, player, prepare } from '../recovery/setup.mjs'

if (!nearest) throw Error('Pass --nearest to select Prism Lock')
process.env.AGENTIC3D_WEB_PLAYER = player
const exe = process.env.AGENTIC3D_BASELINE || binary
for (let i = 0; i < 2; i++) {
  const home = prepare(exe, { history: true, deliver: { winningInputs: inputs } })
  const edit = (base, changes, deliver) =>
    run(home, 'edit', { base, changes, deliver, select: [], label: 'Iteration ' + base }, exe)
  edit(
    2,
    { instances: { coral: { position: [-12, 0, 0] } } },
    { winningInputs: 'base', retime: 'nearest' },
  )
  edit(3, { materials: { blue: { color: '#297788' } } })
  edit(4, { materials: { lemon: { color: '#ffdd66' } } })
  rmSync(join(home, 'exports'), { recursive: true })
  console.log(home)
}
