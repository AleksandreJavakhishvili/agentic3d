# Node 24 agent build

Run from `studio/` with Node 24, npm, Rust/Cargo and the `wasm32-unknown-unknown` target installed.

```sh
npm ci
npm run agent:build
export AGENTIC3D_HOME="$(mktemp -d)"
node release/agent/cli.mjs --compact help
node release/agent/mcp.mjs
```

The last command serves MCP on stdio. For a client configuration, use Node as the executable and the absolute path to `release/agent/mcp.mjs` as its argument. Set a persistent home for real projects. The temporary home above is for experiments. The scripts `npm run -s agent:cli -- inspect` and `npm run -s agent:mcp` also launch the built files. The existing `x` and `mcp` scripts still run source.

Both ESM files use the original entrypoints and complete command registry. No TypeScript loader is needed to start them. Default discovery includes all tools. Optional `--compact` and `--tools inspect,edit` work as in source.

## Build and runtime files

The build runs the locked host and Wasm rigid builds, then esbuild pinned in the npm lockfile. After TypeScript-only changes, run `node tools/build-agent.mjs`. Rebuild after dependency or source changes. Output goes to the ignored `release/agent/` directory, independent of Vite's `dist/`.

Keep the checkout layout and installed dependencies, including development dependencies for commands using Vite or Playwright. The bundles include the MCP SDK, Three.js and glTF processing. Zod stays external so the SDK and application share the installed schemas library. Rapier, pngjs, Vite and Playwright also stay external. The build rewrites each source module's `import.meta.url` relative to the output directory. This preserves paths to guides, browser templates, browser entrypoints and the host-specific `portable/target/release/agentic3d_rigid.node` addon when running from another directory. Keep existing command-specific prerequisites such as the portable core, native renderer and browser where needed.

`npm run agent:test` builds and compares full MCP listings and CLI help against source, exercises compact discovery and schema lookup, reads a guide, and runs native physics through MCP on a scene saved via CLI stdin. Tests use temporary homes and working directories.

## Paired comparison

Use a clean Sculta checkout at `bdf85539a2b458ba50e2acd92ec8a15d3bbc048b` with its release MCP binary built. Set `repo` to that checkout.

```sh
export AGENTIC3D_MCP_ENTRY=release/agent/mcp.mjs
node --import tsx tools/compare.ts "$repo" --paired > /tmp/agent-times.json
node --import tsx tools/compare.ts "$repo" --paired-rss > /tmp/agent-rss.json
```

The entry path resolves from the invoking directory. It also selects the server for ordinary comparisons, `--discovery` and `--rss`. Unset it to restore the source default. Paired modes require it and include a separate Node process running `src/mcp.ts` with tsx. Each run uses a fresh temporary home, reverses engine order on alternate rounds and verifies every GLB outside the timer. The 512 named boxes must have the expected world corners, six complete faces and outward winding. Both Agentic3D processes receive the same `compile_glb` request with `shot: false` and full server defaults.

Cold timings cover launch through exit for one request. Warm timings measure a request and response on a persistent server after five warmups. Peak RSS is measured separately with macOS `/usr/bin/time -l`. JSON includes individual samples.

### Local measurements

Medians on Apple M5 Max, macOS 26.5, Node 24.22.1, with 87 commands registered. Rebuilding after measurement produced identical SHA-256 hashes for both entrypoints.

| Process         | Cold ms (6) | Warm ms (20) | Cold peak RSS bytes (6) | GLB bytes |
| --------------- | ----------: | -----------: | ----------------------: | --------: |
| Source with tsx |     406.573 |        2.892 |             167,354,368 |    40,524 |
| Built ESM       |     188.276 |        2.833 |             120,553,472 |    40,524 |
| Pinned Sculta   |      15.107 |        7.856 |              10,240,000 |   133,968 |

The built server took 54% less cold time and used 28% less peak RSS than source. Warm medians were within 0.06 ms. These are local measurements of one task, including GLB output. They do not establish a general warm throughput improvement.
