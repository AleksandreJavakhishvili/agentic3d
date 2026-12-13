# Exploratium Studio

Local, agent-operated 3D studio. Create scenes through CLI or MCP, inspect them in a read-only WebGL viewer, and produce offline images with Blender Cycles. No agent service, model weights, account or API key required.

## Run

From the studio directory, with Node 24 and Python 3.11 on macOS arm64:

```sh
npm ci
uv venv --python 3.11 ../.venv
uv pip install --python ../.venv/bin/python -r requirements.txt
npm run dev
```

The supplied workspace already has dependencies installed. Skip setup here. Open [the viewer](http://127.0.0.1:4173). Live 3D uses the saved revision. Orbit with drag, pan with right drag, zoom with scroll. The filmstrip shows completed Cycles renders of the current revision, including temporary variations. Scene shows the JSON for the selected image or live view. On a new install, run the following from a second terminal to populate the filmstrip.

```sh
npm run study
```

This creates six PNGs and a Blender master. The first render is 1600 × 1200 at 72 samples. The other five use 960 × 720 at 40 samples. They share a camera and lighting. If you changed the project, load the starting example with `npm run open -- examples/allegra.json` before the study. Opening creates a revision.

Node alone runs the command layer, GLB export and viewer. Set EXPLORATIUM_PYTHON to an absolute Python executable with the pinned dependencies for a different render environment. Set EXPLORATIUM_HOME to an absolute directory to isolate projects. Use the same value in every client. The default is .local inside this repository. PORT overrides 4173. The viewer builds once at startup. Restart it after changing source code.

## Give an agent access

Configure an MCP stdio process with the absolute studio folder substituted below. The silent flag keeps stdout reserved for protocol messages. This example works from outside the repository.

```json
{
  "mcpServers": {
    "exploratium": {
      "command": "npm",
      "args": ["--prefix", "/absolute/path/to/studio", "run", "-s", "mcp"]
    }
  }
}
```

Agents with shell access can use the CLI immediately. [Agent guide](AGENTS.md) covers the workflow, conflicts, examples and tests.

```sh
npm run -s x inspect
npm run -s x objects '{"material":"stone","limit":1}'
npm run -s x render '{"label":"Rose study","changes":{"materials":{"stone":{"color":"#ffd0dd"}}}}'
npm run -s x export
```

## Project map

- [Implementation plan](docs/PLAN.md)
- [Verified milestones and limitations](docs/STATUS.md)
- [Architecture and decision log](docs/ARCHITECTURE.md)
- [Ring](examples/allegra.json), [primitive assembly](examples/assembly.json) and [torus](examples/form.json)
- [Command definitions](src/commands.ts) and [scene schema](src/schema.ts)

The [Majestic Allegra reference](https://majestic-ny.com/products/allegra-eternity-band) informed the ring study. Dimensions, cuts and stone count are estimates for visualization. No manufacturing tolerances, stone weights, certification or calibrated spectral color are implied.
