// Same catalog, player and project for both versions.
import { binary } from '../native-cli.mjs'
if (process.argv[2] !== '--turn') throw Error('Pass --turn for the Switchline fixture')
const { prepare } = await import('../recovery/setup.mjs')
for (let i = 0; i < 2; i++) console.log(prepare(process.env.AGENTIC3D_BASELINE || binary))
