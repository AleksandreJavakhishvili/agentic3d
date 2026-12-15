# Standalone games

Open the exported `index.html` in a WebGL 2 browser. The file contains the evaluated scene, Three.js and the game. It works offline and can be moved by itself.

## Adaptive mesh detail

Set `game.detailPixels` to a positive value up to 8 to limit the projected displacement of a reduced mesh in drawing-buffer pixels. Omit it for full geometry. This option is available in flight, collection and sandbox games. It leaves scene data, colliders, scoring, simulation and replay inputs unchanged.

Try the [Sunskip variant](../examples/sunskip-detail.ts) from the studio directory

```sh
npm run rigid:build
node --import tsx examples/sunskip-detail.ts ../sunskip-detail.html
```

Open the HTML file, start the game and steer with WASD or the arrow keys. At 900 × 640 and device pixel ratio 1, the four visible gates begin with 1,536 triangles each. The nearest switches to 6,144 on approach. The original Sunskip course and this variant share gate dimensions and positions. This variant builds the rings as closed sweeps. The scripted [browser test](../tests/game-detail.test.ts) checks the switch before the first gate crossing. Run it with `TEST_CHROME=1 node --import tsx --test tests/game-detail.test.ts`.

The renderer builds one alternative per eligible shared mesh using the [grid and tube reducer](SHOT.md#bounded-detail-reduction) at a local error limit of 0.025 model units. Each draw submits current model-view transforms, bounding spheres and measured local errors to one Rust batch. The projection bound includes parent scaling, shear, camera focal length, renderer dimensions and, for perspective, depth and distance from the optical axis. Flight enters reduced detail below 80% of the requested limit and returns to full detail when the bound exceeds the limit. Orthographic views decide directly from the current frame so sparse agent observations are independent of earlier camera samples.

The renderer retains full detail for unsupported geometry, meshes crossing the near or far plane and geometry with updated vertex positions. The limit covers projected positions. Material highlights, shadow silhouettes and object visibility at shared edges can change. The browser builds and retains both levels.

The game packager embeds the full Rust WASM module for browser physics or rigs. Otherwise adaptive detail uses a 32,914-byte module with just packet allocation, grid reduction and screen selection. Desktop sandbox simulation stays native. Both WASM builds share the same Rust implementations. Games without browser simulation, rigs or adaptive detail omit both modules.

Inspect `document.querySelector('canvas').dataset.reducedMeshes` for the count selected among visible candidates before frustum culling. With adaptive detail enabled, sandbox `observe_game` and the selected frame of `audit_game` include `detail[objectId].sourceTriangles` and `selectedTriangles` for watched objects. The ID mask and beauty pass use the same selected geometry.

## GPU instancing

Set `game.instancing` to `true` to draw groups of three or more copies of the same geometry and material together. This setting is independent of `detailPixels`. The Sunskip variant above enables both. Flight and collection games group static scenery at load time. The aircraft, gates, collection player, floor, doors, switches, checkpoints and pickups remain independent. Sandbox games update the instance matrices, visibility and bounding spheres on each pose. Physics and agent observation still address individual object IDs. The [observer regression](../tests/game-instances.test.ts) checks the segmentation hash and color error in Orbit Arcade.

Meshes with adaptive alternatives stay independent so copies can select different levels. Reflected, degenerate and sheared matrices fall back to individual draws. A group shares a culling volume, so a single visible member can cause distant copies to be submitted too. Measure scenes with widely spaced objects or many moving bodies before opting in.

### Offline flight measurements

Run `node --import tsx benchmarks/game-detail.mjs` after building the Rust modules. The [recorded trial](../benchmarks/game-detail.json) used offline Chrome at 900 × 640 on an Apple M5 Max. Each mode had one warm-up and six timed runs with the mode order reversed between runs. Startup measures navigation through the first synchronized pixel readback, including browser automation overhead. Each flight advances 180 timed frames at fixed 60 Hz timestamps after ten additional warm-up frames. Frame times include one pixel readback each and exclude display pacing. The script checks the first gate hit and adaptive transitions. It counts WebGL draws separately at frame 181.

| Mode | HTML bytes | Median startup | Median of per-run mean frame times | Draws |
| --- | ---: | ---: | ---: | ---: |
| Full geometry | 1,440,375 | 68.25 ms | 1.03 ms | 193 |
| Adaptive | 1,484,282 | 71.10 ms | 1.03 ms | 193 |
| Instanced | 1,440,393 | 71.00 ms | 0.76 ms | 47 |
| Both | 1,484,300 | 73.10 ms | 0.76 ms | 47 |

Instancing reduced the median frame time by 26% on this course. Adaptive detail alone showed no measurable gain. At frame 181, enabling instancing changed RGBA channel values by an average of 0.00146 on a scale of 0 to 255, with or without adaptive detail. This single-frame check leaves other views and hardware untested.

## Cinder Pass

In [Cinder Pass](../examples/cinder-pass.json), guide the scout to the amber crystal before time runs out. Use the arrow keys, WASD or the touch stick. Go above the first tree-lined ridge and below the second. Falling into the sea or using all 900 ticks ends the run. Restart with R. Select **Watch replay** to follow an agent's route and pause to take over.

The game uses a single procedural heightfield for rendering, walking and [autonomous navigation](SANDBOX.md#route-a-walker-over-terrain). The [recorded route](../examples/replays/cinder-pass.json) wins at tick 213 on both native and Rapier. The [tests](../tests/terrain-navigation.test.ts) run both offline packages in Chrome when `TEST_CHROME=1`.

The sandbox header shows a countdown when an unconditional timer rule contains a loss action. The earliest such timer sets the deadline. The display follows simulation ticks through pause, restart and replay. Conditional timers with score, probe or touching requirements do not set a deadline.

## Switchline

[Scene](../examples/switchline.json) · [Winning input](../examples/replays/switchline.json) · [Beam triggers](SANDBOX.md#beam-triggers)

Choose **Take control** and use WASD or the arrow keys. Roll right through the first mint gate, turn up along the first dotted line, then go right through the center gate. Turn down along the second dotted line and cross the last gate. A red beam ends the run. Press R to restart.

Each of the six beam rules references a visible part and its local Y axis. Edit the strip’s position or length in the scene to change the crossing without editing the rule.

The [replay tests](../tests/beam-rules.test.ts) check both solvers in a disconnected browser. The winning run scores at ticks 34, 214 and 394. Holding Right from the start loses at tick 124. To inspect the first gate and export the replay from the studio directory, run

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/switchline.json >/dev/null
  node -p "JSON.stringify({...require('./examples/replays/switchline.json'),stride:400,stop:{kind:'rule',index:1}})" | npm run -s x trace_game -
  node -p "JSON.stringify({replay:require('./examples/replays/switchline.json')})" | npm run -s x package_game -
)
```

## Light Relay

[Scene](../examples/light-relay.json) · [Winning input](../examples/replays/light-relay.json) · [Rule probes](SANDBOX.md#rule-probes)

Select Take control, move along the track with Left and Right, and tap Space at each mint mark. The first rule sweeps a 1 mm sphere toward the shields. Clipping one ends the run. Each gold relay responds only when it is the nearest object on the forward ray. A successful tap uncovers its mint socket. Release Space between taps.

The [offline tests](../tests/probe-rules.test.ts) play the same recording with both solvers. The three taps score at ticks 34, 144 and 214. To reproduce the native run and export a standalone HTML file with playback and takeover, run these commands from the studio directory.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/light-relay.json >/dev/null
  npm run -s x play - < examples/replays/light-relay.json
  node -p "JSON.stringify({replay:require('./examples/replays/light-relay.json')})" | npm run -s x package_game -
)
```

## Sun Arcade

[Scene](../examples/sun-arcade.json) · [Winning input](../examples/replays/sun-arcade.json) · [Compound colliders](PHYSICS.md#compound-colliders)

Roll right through the first arch. Pause in the middle until the second arch lines up, then continue to the sun. Each arch is a prefab with a single animated body. Hitting either post triggers the same loss rule. The timed planner found the same 560-tick route on both backends.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/sun-arcade.json >/dev/null
  npm run -s x navigate_game '{"floor":"deck","target":[50,0],"timing":{}}' > "$AGENTIC3D_HOME/plan.json"
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/plan.json').replay})" | npm run -s x package_game -
)
```

## Canal Sprint

[Scene](../examples/canal-sprint.json) · [Winning input](../examples/replays/canal-sprint.json) · [Wheeled vehicles](PHYSICS.md#wheeled-vehicles)

Hold W to accelerate. Turn right with D after the first mint gate, straighten across the bridge, then use A to line up with the finish. Space brakes. The replay reaches the second gate on tick 263. Falling into the canal or running out of time ends the race.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/canal-sprint.json >/dev/null
  npm run -s x play - < examples/replays/canal-sprint.json
  node -e 'console.log(JSON.stringify({...require("./examples/replays/canal-sprint.json"),stride:10,observe:["kart"]}))' | npm run -s x trace_game - > "$AGENTIC3D_HOME/trace.json"
  node -e 'console.log(JSON.stringify({replay:require("./examples/replays/canal-sprint.json")}))' | npm run -s x package_game -
)
```

## Tide Dial

[Scene](../examples/tide-dial.json) · [Winning input](../examples/replays/tide-dial.json) · [Walking controller](PHYSICS.md#walking-characters)

Wait for the gold hand to point at the mint diamond. Hold Up and press Space to jump. On touch, use the stick and Action. The six-second dial carries the character a quarter turn in 90 ticks. Jumping immediately misses the dock and hits water at tick 46. The bundled replay jumps on tick 91 and reaches the gem at tick 123 on both backends.

The deck and hand share one animated transform. A cylinder collider supports the rider. The collectible uses the same procedural round cut available to the jewelry tools, with a spherical trigger. The replay uses ordinary walking inputs. Inspect the rider’s ground state and position before takeoff with the following commands.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/tide-dial.json >/dev/null
  npm run -s x play - < examples/replays/tide-dial.json
  node -p 'JSON.stringify({...require("./examples/replays/tide-dial.json"),stride:1,observe:["rider"]})' | npm run -s x trace_game - > "$AGENTIC3D_HOME/trace.json"
  node -p 'JSON.stringify({replay:require("./examples/replays/tide-dial.json")})' | npm run -s x package_game -
)
```

### Try a tilted deck without saving

Pass a scene patch as `changes` to `play`, `trace_game`, `sample`, `navigate_game`, `time_action`, `package_game`, `movie`, `export` or `cad`. The revision stays unchanged. With `capture: true`, the trace includes the patch in its capture so you can pass the capture directly to `sample`, `render`, `export` or `movie`. A movie plays through the captured tick. By default the GLB and editable JSON contain the final pose. Add [motion settings](SHOT.md#bake-a-recorded-game-or-simulation) to export an animated GLB and the live project. For CAD, add `format` as described in [simulation export](PHYSICS.md#export-a-captured-simulation). When reusing inputs alone, supply the same patch again.

The [tilt patch](../examples/patches/tide-dial-tilt.json) adds up to 16° of roll while the dial turns. The same jump wins at tick 126 on both backends. The exported file includes the edited scene.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/tide-dial.json >/dev/null
  node -p 'JSON.stringify({changes:require("./examples/patches/tide-dial-tilt.json"),replay:require("./examples/replays/tide-dial.json")})' | npm run -s x package_game -
)
```

## Skywell

[Scene](../examples/skywell.json) · [Winning input](../examples/replays/skywell.json) · [Controller tests](../tests/mesh-walk.test.ts)

Move right up the incline. Press Space on the amber stripes and keep moving toward the crystal. The deck is a single triangle mesh with a rectangular opening. The replay jumps on tick 37 and wins on tick 89. Holding right on the center line without jumping drops the character into the water.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/skywell.json >/dev/null
  npm run -s x play - < examples/replays/skywell.json
  node -e 'console.log(JSON.stringify({replay:require("./examples/replays/skywell.json")}))' | npm run -s x package_game -
)
```

Open the printed HTML path to watch the saved run or take control. The browser can play the file offline.

## Beacon Steps

[Scene](../examples/beacon-steps.json) · [Winning input](../examples/replays/beacon-steps.json) · [Walking controller](PHYSICS.md#walking-characters)

Hold Right to climb the stairs. Press Space or Action on the yellow stripes and keep moving toward the beacon. The recorded jump begins at tick 58 and reaches the beacon at tick 117 on both backends. Skipping the jump loses on tick 90.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/beacon-steps.json >/dev/null
  npm run -s x play - < examples/replays/beacon-steps.json
  node -e 'console.log(JSON.stringify({...require("./examples/replays/beacon-steps.json"),stride:1,observe:["pip"]}))' | npm run -s x trace_game - > "$AGENTIC3D_HOME/trace.json"
  node -e 'console.log(JSON.stringify({replay:require("./examples/replays/beacon-steps.json")}))' | npm run -s x package_game -
)
```

## Signal Run

[Scene](../examples/signal-run.json) · [Winning input](../examples/replays/signal-run.json) · [Rigid sensor API](PHYSICS.md#rigid-sensors)

Steer the puck with WASD, arrows or the touch stick. Weave between the coral strips to collect three mint pads. The strips and pads both use nonblocking sensor bodies. The rules decide which crossings award points and which end the run. Going straight right loses at the first strip.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/signal-run.json >/dev/null
  npm run -s x play - < examples/replays/signal-run.json
  node -e 'console.log(JSON.stringify({replay:require("./examples/replays/signal-run.json")}))' | npm run -s x package_game -
)
```

## Return Trip

[Scene](../examples/return-trip.json) · [Winning input](../examples/replays/return-trip.json) · [Joint crossings](SANDBOX.md#joint-crossings)

Tap Space when the black stripe enters mint. The shuttle must return to the ivory line twice before the timer runs out. Red ends the run. A velocity motor reverses on the button press, then drives outward automatically when the carriage crosses 4 mm on the return. The scoring boundaries depend on measured travel. The saved input presses at ticks 231 and 671 and wins at tick 892 on native and 893 on Rapier.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  npm run -s x simulate '{"steps":400,"stride":400,"stop":{"kind":"joint","joint":"shuttle","metric":"travelMm","direction":"rising","at":54}}'
  node -p "JSON.stringify({...require('./examples/replays/return-trip.json'),stride:500,stop:{kind:'joint',joint:'shuttle',metric:'travelMm',direction:'falling',at:4}})" | npm run -s x trace_game -
  node -p "JSON.stringify({replay:require('./examples/replays/return-trip.json')})" | npm run -s x package_game -
)
```

On native, the first automatic reversal fires at tick 450. Remove the stop and request `"jointCertificate":{"tick":450,"throughTick":451,"check":true}` to [verify the solves](../verification/README.md#replay-joint-controls-from-a-game) on either side of the change from −32 to +32 mm/s.

## Dial Catch

[Scene](../examples/dial-catch.json) · [Winning input](../examples/replays/dial-catch.json) · [Joint settings](PHYSICS.md#mechanical-joints-and-motors)

Press Space once as the gold hand approaches the mint ring. The command moves the red pin outward. It must pass through the ring before the timer expires. A hinge drives the hand and a slider carries the pin. Pressing too early leaves the pin beyond the ring.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/dial-catch.json >/dev/null
  npm run -s x play - < examples/replays/dial-catch.json
  node -e 'console.log(JSON.stringify({replay:require("./examples/replays/dial-catch.json")}))' | npm run -s x package_game -
)
```

The saved input triggers `slide` at tick 162 and wins at tick 172 with Rapier. Set `physics.backend` to `native` in a copy of the scene to run the same controls with the independent solver. Its replay wins at tick 170. Open the returned HTML locally and select **Watch replay** to reproduce it.

## [Moon Orchard](SANDBOX.md)

A physics game built with reusable assemblies, sensors, contacts and actions. The [authoring guide](SANDBOX.md) includes the winning replay and session API.

## [Sunskip](../../Sunskip.html)

Fly through at least 12 of 18 rings in a single pass. Move with WASD or the arrow keys. On touchscreens, drag away from the starting point of your touch, then release to level out. Align the white sight with the gold cross. A centered hit earns 150 points, another hit earns 100, and a miss resets the streak multiplier. The multiplier tops out at 5. Press P or Escape to pause and R to retry. Sound is opt-in. Your best score is stored locally when the browser allows it.

Run `npm run sunskip` from `studio/` to generate [the scene](../examples/sunskip.json) and a standalone HTML game in the parent folder. [The generator](../examples/sunskip.ts) opens a temporary project using the SDK. Changes to the generated JSON are overwritten when regenerating. To edit that JSON independently, load a copy and run `package_game` instead.

```sh
(
 export AGENTIC3D_HOME="$(mktemp -d)"
 npm run -s open -- examples/sunskip.json
 npm run -s x play '{"inputs":[{"x":0,"y":0,"ticks":156}]}'
 npm run -s x package_game
)
```

The game field uses `mode: "flight"`, a named player, an ordered array of gate names, a target hit count in `goal`, and an initial `speed`. The aircraft assembly follows the player through parent links. Gate meshes should be thin circular hoops in XZ with centers in ascending Y order. The flight corridor spans X from −18 to 18 and Z from 2 to 17. Forward speed increases with gate progress. At 60 Hz the game interpolates the aircraft center at each crossing, scoring against the outer radius. Wings and scenery have no physical collisions. This is arcade flight with a dedicated movement model. Rapier and the native rigid body solver remain separate studio simulations.

The same simulation runs in the packaged browser and the agent's `play` command. The latter reports position, velocity, next gate, streak, score and completion. [Flight tests](../tests/flight.test.ts) include a full headless solution and offline browser checks. The sky, water, camera and audio are supplied by the flight runtime. The scene contains the plane, islands and gates.

## [Pearl Lagoon](../examples/game.json)

Steer the white pearl through the four gold lights with the arrow keys, WASD or the on-screen direction pad. Hold two directions to move diagonally. The coral banks and trees block the pearl. Try the outside loop first, then slip between the upper bank and the left bank for the center light. Press R or use Restart to reset, including after a win.

## [Aurora Relay](../examples/game-relay.json)

Move up from the lower left to the mint switch. The matching gate disappears. Turn right, cross the pulsing violet checkpoint and collect the gold light. Head down the far right lane to the second checkpoint. Red vents send you back. Try crossing the lower vent before activating the switch to see a retry from spawn.

From the studio directory, load the scene in an isolated project, replay the route and package the game.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
npm run -s open -- examples/game-relay.json
npm run -s x play '{"inputs":[{"x":0,"y":1,"ticks":120},{"x":1,"y":0,"ticks":200},{"x":0,"y":-1,"ticks":120}]}'
npm run -s x package_game '{}'
```

## Configure a collection level

[The example](../examples/game.json) uses an assembly. The same settings work with named objects from an evaluated generator. Put the following field on the scene.

```json
{
  "game": {
    "floor": "island",
    "player": "pearl",
    "pickups": ["east", "north", "west", "heart"],
    "obstacles": ["bank0", "bank1", "bank2", "bank3", "tree0", "tree1"],
    "speed": 6
  }
}
```

Each role takes a distinct object name. Supply 1–128 pickups and up to 256 obstacles. Omitting obstacles gives an empty list. Other objects are scenery. Place the player at its initial position and set all heights in the scene. An orthographic camera frames the floor with positive Y up on screen. The game uses its own lights and approximates materials using base color, roughness and metal type.

Collision uses the XY projection of each object's world-axis-aligned bounding box, including transformed vertices. Z is visual only. The player must fit on the floor at spawn without overlapping pickups or obstacles. Each pickup center must be a legal player position. Validation does not check for a connected route. Leave gaps wider than the player and verify a solution by replay.

Speed is in mm/s, positive and at most 10000. Each 60 Hz step is limited to half the smaller player dimension by rejecting excessive speeds. The simulation clips movement to the floor and resolves X before Y, allowing sliding along walls. Overlap collects a light once. Edge contact alone does not count.

## Optional triggers

Aurora Relay adds these fields inside `game`. Each list defaults to empty. An edit replaces the whole game configuration. Set `game` to `null` in an edit to remove it.

```json
{
  "doors": [{ "object": "gate", "switches": ["relay"] }],
  "checkpoints": ["west", "east"],
  "hazards": ["vent", "rift"]
}
```

- Configure up to 64 doors with 1–32 distinct switch names each. Multiple doors can reference the same switch. Each switch stays active after contact. A door blocks like a wall until all its switches activate, then disappears and allows movement from the next tick. Opening doors is optional for victory.
- List up to 128 checkpoints in order. Only the next pad pulses and counts, at most one per tick. Touching a later pad early gives no credit. Win by visiting every checkpoint in order and collecting all pickups in any order.
- List up to 128 hazards. Hazard overlap takes priority over switches, checkpoints and pickups after movement. It consumes the tick and returns the player to the last credited pad's center or the initial spawn. Progress persists, and remaining inputs continue. Restart clears all progress and retries.

Keep spawn clear of every role. Trigger centers must fit on the floor clear of walls and closed doors. Pickup, switch and checkpoint centers must also be safe from hazards. Use distinctive materials for hazards and matching colors for linked switches and doors. The browser dims activated switches and completed pads.

## Runtime API

Import from `src/game.ts`. Call `validateGame(frame)` after evaluation to check references and placement. It accepts ordinary scenes without game settings. Both `packageGame(frame, revision)` and `playGame(frame, inputs)` require settings and validate them. Packaging returns `{html}` with a path under `$AGENTIC3D_HOME/exports/r<revision>-<uuid>/` (default home `.local`). No server or build step is needed on the receiving machine.

`inputSchema` parses the entire replay array. Supply runs of 1–600 integer ticks, up to 72,000 ticks in total. Both axes range from −1 to 1. Vectors longer than one are normalized. This replay wins the example.

```json
[
  { "x": 1, "y": 0, "ticks": 160 },
  { "x": 0, "y": 1, "ticks": 100 },
  { "x": -1, "y": 0, "ticks": 160 },
  { "x": 1, "y": 0, "ticks": 60 },
  { "x": 0, "y": -1, "ticks": 50 },
  { "x": 1, "y": 0, "ticks": 20 }
]
```

Every call starts fresh. The result contains player center `x` and `y`, elapsed `ticks`, a `won` flag, ordered `collected` IDs and `total` pickup count. The result also lists `activated` switch IDs, `opened` door IDs, credited `checkpoints`, `checkpointTotal` and the number of `failures`. Simulation stops on the winning tick.

Run `TEST_CHROME=1 node_modules/.bin/tsx --test tests/game.test.ts` from studio with Google Chrome installed. Both browser tests load local files with networking disabled. They cover keyboard and touch play, restarts, a hazard retry and a complete Aurora Relay run. Headless tests replay both full levels.
