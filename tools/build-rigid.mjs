import { execFileSync } from 'node:child_process'
import { copyFileSync, renameSync } from 'node:fs'
const args = [
  'build',
  '--locked',
  '--release',
  '--manifest-path',
  'portable/rigid/Cargo.toml',
  '--target-dir',
  'portable/target',
]
const lib = {
  darwin: 'libagentic3d_rigid.dylib',
  linux: 'libagentic3d_rigid.so',
  win32: 'agentic3d_rigid.dll',
}[process.platform]
if (!lib) throw Error('Unsupported Rust host ' + process.platform)
execFileSync('cargo', args, { stdio: 'inherit' })
const addon = 'portable/target/release/agentic3d_rigid.node'
const staged = addon + '.' + process.pid
copyFileSync('portable/target/release/' + lib, staged)
renameSync(staged, addon)
execFileSync(
  'cargo',
  [...args, '--lib', '--example', 'agentic3d_detail', '--target', 'wasm32-unknown-unknown'],
  { stdio: 'inherit' },
)
