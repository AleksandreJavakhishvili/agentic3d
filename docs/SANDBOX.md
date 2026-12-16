# Author a physics game

[Moon Orchard](../examples/orchard.json) is an ordinary assembly with materials, a camera, physics, [prefabs](PREFABS.md) and game rules. The player loads the same JSON as the studio. No game-specific source is required to change its layout, controls, goals or trigger responses.

## Run the example

Open [the standalone game](../../Moon%20Orchard.html) in a WebGL 2 browser. Roll the white moon with WASD, arrows or the touch stick. Collect the upper-left sun to open the gate. Cross the top lane, then turn down the right edge. Press Space or Action a little before reaching the striped rail. The red pool returns the moon to its starting point. P pauses and R restarts.

Use this isolated project to test the route and build a fresh copy from `studio/`. The final command prints the standalone file path.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orchard.json
  npm run -s x play '{"inputs":[{"x":0,"y":1,"ticks":190},{"x":1,"y":0,"ticks":300},{"x":0,"y":-1,"ticks":60},{"x":0,"y":-1,"action":true,"ticks":100}]}'
  npm run -s x package_game
)
```

The same arguments work through MCP and the TypeScript SDK. Each play call starts from the chosen revision. The packaged game uses the physics backend saved in that revision. To try another engine, pass [temporary solver settings](#compare-game-replays) when packaging. Native-only builds exclude Rapier.

## Jump from a cloth surface

[Sky Chimes](../examples/sky-chimes.ts) uses a [pinned sheet](PHYSICS.md#cloth-and-rigid-contact) as a trampoline. Collect three crystals in 20 seconds. The sphere needs to be touching the sheet for Space or Action to launch it. Steer left and right between jumps. Falling to the floor ends the round.

Run `node --import tsx benchmarks/cloth/game.ts --movie` in the studio directory. The script checks the winning inputs, writes the scene to `../Sky Chimes.json`, packages an offline game in `../Sky Chimes.html` and renders a replay in `../Sky Chimes.mp4`. Omit the flag to skip ffmpeg. Open the HTML and choose Take control or press R to control the marble. Watch replay plays the [recorded route](../examples/replays/sky-chimes.json).

Add `--native` to package `../Native Sky Chimes.html` without Rapier. The [native route](../examples/replays/sky-chimes-native.json) waits ten ticks longer before the third jump because the marble is still airborne at tick 260. Use recordings with the backend they were captured on.

Use this sequence to locate the first contact and its displacement in a fresh workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- "../Sky Chimes.json"
  node -p "JSON.stringify({...require('./examples/replays/sky-chimes.json'), watch:['net'], stop:{kind:'contact',phase:'begin',pair:['marble','net']}})" | npm run -s x trace_game -
)
```

The last trace sample has `objects.net.cloth` with world bounds and maximum displacement in millimetres. The net's object matrix stays fixed while the vertices move. Use `observe_game` to inspect the deformed silhouette at a replay tick. `play` and SDK session snapshots report a compact `cloth` map. For rendering, `session.visualSnapshot()` also returns local XYZ arrays under `positions` for visible deforming meshes. Standalone WebGL, replay observation and movie capture use the same sampled geometry.

Native and Rapier sheets participate in `contact` triggers, `touching` guards and `collisions` actions. Set `collidesWith` to `[]` to let objects pass through a sheet and omit it to restore the initial filter. The sheet continues to deform. The player, controller, force, impulse and reset targets must be dynamic rigid bodies. Sheets reject `enable` actions. Ray and path queries still use rigid geometry only.

## Animated gameplay and lighting

[Orbit Arcade](../examples/orbit-arcade.json) uses a shared rotating prefab to move three pairs of pickups and hazards. Steer the white ball with the arrow keys or WASD. Collect gold coins and avoid the red discs. A red hit returns the ball to spawn without clearing the score. The [recording](../examples/replays/orbit-arcade.json) wins on native at tick 418 and Rapier at tick 420 in the tested build. The solvers can differ by a few ticks, so route checks should use events and final state.

Run from `studio/` to package the interactive replay. Select **Watch replay** or **Take control** in the resulting offline HTML.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orbit-arcade.json
  npm run -s x play - < examples/replays/orbit-arcade.json
  node -p "JSON.stringify({replay:require('./examples/replays/orbit-arcade.json')})" | npm run -s x package_game -
)
```

- A session samples [transform tracks](ANIMATION.md) at simulation time, including tick zero. Animated parts without bodies can act as sensors. Their motion participates in the same swept distance check as moving players. Each fixed step approximates the path between its endpoints with a line. Use a smaller physics timestep for very fast curved paths.
- A decoration inherits the nearest body’s simulated position and orientation. Its own local animation and intermediate parents still apply. Geometry dimensions never stretch child offsets. Animate kinematic bodies for moving colliders. The sandbox rejects a track that would reposition a dynamic or fixed body, including through a parent.
- Camera tracks apply to the packaged view, stills and movies. Live display fits the authored span to the available window. A win or loss freezes the clock for transforms, camera, lights and exposure.
- The default browser rig uses directional lighting with shadows. Set `game.lighting` to `"studio"` to use the authored rectangular panels with animated positions, power and exposure. This mode uses the studio viewport’s panel orientation, radiance and filmic exposure mapping. Enable [preview shadows](SHOT.md#panel-shadows-in-webgl) on up to four individual panels. Environment reflections, gem optics and indirect lighting still require separate rendering. Use the studio renderer for final captures.

## Follow a moving object

[Lantern Run](../examples/lantern-run.json) places four lanterns along a 400 mm track. Steer the pearl right, alternating between the far and near lanes. Try the [recorded route](../examples/replays/lantern-run.json) or take control midway. These commands create an isolated project, check every game tick and package a standalone HTML file with replay controls.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/lantern-run.json
  route=$(cat examples/replays/lantern-run.json)
  npm run -s x audit_game "{\"replay\":$route,\"stride\":1,\"width\":360,\"height\":240}"
  npm run -s x package_game "{\"replay\":$route}"
  npm run -s x movie "{\"replay\":$route,\"width\":864,\"height\":576,\"fps\":24,\"samples\":14,\"toneMapping\":\"filmic\",\"denoise\":true}"
)
```

Set `game.follow` to `{}` for immediate tracking on world X and Y. Omit it to use the authored shot alone. Lantern Run uses these settings to leave room ahead of the player and stop scrolling near the ends.

```json
{
  "axes": "x",
  "offset": [12, 0, 0],
  "deadZone": [4, 0, 0],
  "halfLife": 0.08,
  "bounds": { "min": [-148, -100, -100], "max": [148, 100, 100] }
}
```

- `entity` defaults to the player. Use a part name such as `lamp2_globe` to follow another object. Hidden targets retain their world transform for tracking.
- `axes` accepts x, y, z, xy, xz, yz or xyz. The anchor starts at the object's center plus a constant world-space offset in mm on those axes. Untracked axes retain the authored shot.
- `deadZone` gives half widths in mm. The anchor stays still inside that box and follows the nearest edge outside it. Bounds limit the anchor. A positive `halfLife` halves the remaining error to a stationary goal in that many seconds. Offset, dead zone and half-life default to zero.
- Spawn and body reset snap to the bounded anchor. Every simulation tick updates tracking after gameplay actions. The final pose holds after victory or loss.
- The camera translates its eye and target together by the anchor's displacement from the original target. Authored pans and zooms still apply and may move the final shot beyond anchor bounds. Translation stops at scene coordinate limits. The default browser shadow light moves with the shot. Studio lights stay in world space unless animated.

With tracking enabled, inspect `camera` in play results, trace samples and observation results. Replay renders, movies and frozen assemblies use the same camera. Supply a replay to capture gameplay. An ordinary still uses the authored camera. Tracking does not test for obstacles. Use the [visibility audit](#check-visibility-across-a-replay) to find occlusion and clipping.

## Inspect the game camera

Use `observe_game` through the CLI, MCP or `studio.call` to check what a sandbox camera can see. It runs the simulation in the local engine and draws the resulting snapshot through the packaged game's WebGL viewport in offline Chrome. Run `npm ci` and install Google Chrome on the host. A GPU is optional. The reviewer uses the full requested width and height for the game area and excludes controls and overlays. Match the size of the game's canvas when comparing framing.

From `studio/`, capture the opening shot and then follow the recording to a specific tick.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orbit-arcade.json
  npm run -s x observe_game '{"watch":["pearl","mid_sun","deck"]}'
  node -p "JSON.stringify({replay:{...require('./examples/replays/orbit-arcade.json'),tick:200},watch:['pearl','west_sun']})" | npm run -s x observe_game -
)
```

Pin `revision` to compare shots. Pass temporary scene patches in `changes` to try lighting, camera or layout edits without writing history. Omit `replay` for spawn. Omit `replay.tick` for the end of the inputs. If a game finishes early, the response includes both the requested tick and the held terminal tick. Set `width` and `height` individually from 128 to 1920 pixels. Defaults are 960 × 640. The default watch list contains the player. Supply up to 16 expanded object names to inspect other parts.

Open the returned `review` HTML offline to switch between the color image and the object mask. Select a visible pixel or use the menu. Only watched objects have measurements. The page embeds the two images and object names. It omits local paths, scene geometry and recorded controls. MCP also sends the camera image inline when it is under 3,000,000 bytes.

The result includes `png`, `segmentation` and `manifest` paths. The manifest records the object-to-RGB palette, scene and image hashes, browser version, inputs and temporary changes. A black mask pixel is background. Object colors stay fixed across ticks of one scene, including after objects disappear. Use names to match objects across different scenes.

| State | Interpretation |
| --- | --- |
| `hidden` | Game logic removed the object from view, possibly through its parent. |
| `outside` | Projected geometry bounds lie beyond a camera plane. |
| `no-samples` | Bounds overlap the view but no face covered a pixel center in isolation. Check tiny geometry, facing and clipping. |
| `occluded` | Other meshes cover every in-frame sample. |
| `partial` | Other meshes cover some samples. |
| `visible` | All sampled in-frame pixels of this part are visible. |

The ID pass uses opaque, single-sample depth testing. It measures each watched mesh in isolation to get `projectedPixels`, then compares the full scene at those positions. `visibleFraction` uses only the portion inside the frame. Check `clippedBy` separately for vertices outside any camera plane. `bounds` uses visible pixels in top-left coordinates. `blockers` lists up to eight frontmost objects by covered pixel count. An attached decoration may legitimately cover its parent. Rule traces alone cannot identify this.

Visible pixels also get mean luma and luma standard deviation on a 0–255 scale. The clipping fraction counts pixels whose largest channel is at most 2 or at least 254. Antialiased edges in the color image can include both foreground and background. These metrics describe the WebGL preview. Use `render` with the same replay for a studio-quality still.

## Check visibility across a replay

Use `audit_game` to find camera problems between screenshots. It advances one sandbox session, reuses the WebGL camera and depth buffers, and draws a color image at the first failed sample. When all checks pass, it captures the last sample instead. A failed check returns a successful tool response with `audit.passed` set to false. MCP includes the representative PNG under the same size limit as `observe_game`.

The example below checks every tick of Orbit Arcade including spawn. Setting `minFraction` to 1 flags even a one-pixel obstruction.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orbit-arcade.json
  node -p "JSON.stringify({replay:require('./examples/replays/orbit-arcade.json'),stride:1,minFraction:1})" | npm run -s x audit_game -
)
```

| Input | Behavior |
| --- | --- |
| `replay` | Required recording with `inputs`. Use top-level `start` and `end` for the inclusive tick range. Defaults to the whole recording. |
| `stride` | Sample every 12 ticks by default. Both endpoints are included even if the interval is shorter than a stride. The simulation always processes intermediate inputs. A terminal game contributes its final pose once. |
| `minFraction` | Minimum unobstructed share of on-screen samples. Defaults to 0.75. An entirely blocked object always fails. |
| `minPixels` | Minimum visible pixels at the chosen resolution. Defaults to 1. |
| `allowHidden` | Defaults to false. Enable to exempt objects disabled by rules, such as collected pickups. |
| `allowClipped` | Defaults to false. Enable to permit partial clipping. Objects entirely outside the view or without raster samples still fail. |
| `renderBudget` | Optional. Pass `{}` for counters or set inclusive nonnegative integer limits such as `{"calls":40,"triangles":30000}`. |
| `width`, `height` | Default 480 × 320. For longer recordings, split the range or lower the resolution. Limit each call to 3,600 samples and 500 million pixel tests, estimated as samples × width × height × (1 + number of watched objects + one extra pass when measuring a render budget). |

Use `watch`, `changes` and `revision` as in `observe_game`. The returned `tick`, `score`, `status` and `observations` describe the screenshot. Read `audit.finalTick`, `audit.finalScore` and `audit.finalStatus` for the end of the scan. Each object's summary includes state counts, the lowest measured visible fraction, first and longest consecutive failure runs, and the biggest blockers by summed pixel count across failed samples. The lowest fraction excludes ticks with no projected pixels. Check state counts for hidden or off-screen intervals.

Open `review` offline and select a watched part. The slider inspects individual measurements while the screenshot remains fixed. The JSON `manifest` contains the full timeline. Run `observe_game` with a timeline tick in `replay.tick` and matching dimensions to see another image. A stride greater than one can miss a short obstruction. Failure runs describe consecutive **samples** and do not assert anything about unsampled ticks.

### Check WebGL rendering work

Both `observe_game` and `audit_game` return `renderStats.calls` and `renderStats.triangles` for the captured tick. These count scene submissions including shadow maps. The ID mask, individual visibility passes and HTML overlays are excluded. Instanced draws count once per submission and triangles count once per submitted instance. Use timing benchmarks separately to measure speed.

Add `renderBudget` to `audit_game` to render every sampled tick. This adds work to the usual visibility scan. Read `audit.render.calls` and `audit.render.triangles` for each peak value and its earliest tick, and `audit.render.failedSamples` for the number of samples over either limit. The manifest timeline includes `renderStats` and `exceeded` at each sample. The first failure of either visibility or rendering selects the screenshot. A render-only failure has an empty `audit.firstFailure.objects` and lists the failed limits in `audit.firstFailure.exceeded`. With no budget, only the selected tick gets render counters.

Run the [paired SDK example](../examples/orbit-budget.ts) from the studio directory with local Chrome and the Rust modules built.

```sh
node --import tsx examples/orbit-budget.ts /tmp/orbit-budget
```

The example uses a disposable workspace. It checks one recording twice with a 40-draw limit and a temporary instancing change. It verifies matching terminal tick, score, status and player visibility summary, then writes two standalone HTML reports. On the development Mac, all 36 original samples exceeded the example limit and all 36 instanced samples passed. Peak draw calls fell from 93 to 33 with 25,380 peak triangles in both scans. The screenshots show different ticks because the first run failed at spawn and the second passed through the final sample.

### Reproduce the Orbit Arcade adjustment

The original red hazard covered a small portion of the ball just before a reset. To compare a smaller disc without changing its trigger, repeat the scan with a temporary prefab replacement. The following snippet runs in the same temporary project after opening the example.

```sh
node -e '
const {dial}=require("./examples/orbit-arcade.json").prefabs
dial.parts.danger.dimensions=[6,6,1]
console.log(JSON.stringify({
  replay:require("./examples/replays/orbit-arcade.json"),
  changes:{prefabs:{dial}},stride:1,minFraction:1
}))' | npm run -s x audit_game -
```

The trigger uses the center and sensor radius. This adjustment changes only the displayed cylinder dimensions. Always check the resulting playthrough for readability as well as visibility.

## Entities and components

Set `game.mode` to `sandbox`. Each evaluated object is addressable by name. A [prefab instance](PREFABS.md) named `east` with a part named `core` exposes `east_core`. Put collision bodies in physics and components in `game.entities`. The player can be a dynamic body with an optional impulse controller or a [walking character](PHYSICS.md#walking-characters).

- For a driving player, set [`vehicle`](PHYSICS.md#wheeled-vehicles) on a solid dynamic chassis and omit the entity controller. Input `y` sets throttle, `x` steers and holding Action brakes. Inspect `vehicles` in replay and trace samples.
- For a walking player, set `walk` on the kinematic physics body. Omit the entity controller. The player receives the movement axes directly. Pressing Action requests a jump and also triggers any authored action rules. Holding Action does not repeat the jump. [Beacon Steps](GAME.md#beacon-steps) shows the scene and replay.

- A controller applies horizontal impulses toward the requested XY velocity. Speed is in mm/s and response sets how quickly the body approaches that speed. Controllers share a single player's axes. The controller estimates velocity from consecutive poses.
- A [rigid sensor](PHYSICS.md#rigid-sensors) uses the whole fitted collider. Set `sensor: true` in the physics body. Use `enter` and `exit` rules with the sensor as `entity` and optionally specify `other` to select one actor. Each rule can fire once per tick even when several actors enter. The event stream records each pair. Choose one sensor type per object.
- A game entity sensor watches a dynamic or walking actor's origin within a spherical radius in millimetres. The player is the default actor. Set `watch` to another body's name to detect a movable puzzle piece. A segment test also detects a complete crossing within one step.
- Parts without bodies follow their nearest physics ancestor. A part with a separate body moves independently. Enable actions target one object and disable collision when a body is hidden. Dynamic bodies and walkers pause while disabled. Animated kinematic bodies keep tracking the clock so that re-enabling them does not replay missed movement. Attached visuals follow their body's visibility.

## Rules

Each fixed tick applies control input, advances the selected solver, collects contacts and sensor crossings, then evaluates rules in array order. Use `on.type` to select an event.

| Trigger | Parameters | Fires |
| --- | --- | --- |
| enter, exit | entity, optional other | At the boundary of a sensor |
| contact | entity, other | When two bodies begin touching |
| impact | entity, other, optional speed and impulse bounds | Once per tick if a rigid contact satisfies every bound |
| rayTransit | query, optional target | First eligible entry into a finite beam during the tick |
| support | entity, phase, optional ground and triangles | When a walker enters or leaves the selected support |
| joint | joint, metric, direction, at | When a joint crosses the threshold during the physics step |
| action | none | On the rising edge of the action button |
| timer | ticks | At every positive multiple of the interval |

A rule can require `minScore`, a current `touching` pair, or `once` per session. Available actions add score, change collision filters, enable or disable an object, reset a dynamic body or walker, retarget a motor, apply a 3D impulse in kg mm/s, or finish with won or lost status. An explicit finish stops subsequent actions. Otherwise reaching the score goal at the end of the step wins. A reset restores the body's authored pose and velocities while retaining score and trigger history.

For example, this rule lets the moon jump only from the deck.

```json
{
  "on": { "type": "action" },
  "touching": ["moon", "deck"],
  "actions": [{ "type": "impulse", "target": "moon", "vector": [0, 0, 55] }]
}
```

### Walking support

Award a point for reaching the far side of [Skywell](GAME.md#skywell). In the scene's rules, replace the crystal score rule with this one to win on landing.

```json
{
  "on": { "type": "support", "entity": "pip", "phase": "begin", "ground": "deck", "triangles": [10, 11] },
  "actions": [{ "type": "score", "amount": 1 }]
}
```

Use `begin` for entering the region and `end` for leaving it. The two faces form one region, so walking across their shared edge fires neither event. Omit `triangles` to select the whole solid body. Omit both filters to detect gaining or losing any footing. A walker starting on a platform first gains support during tick 1. Face indices start at zero and refer to the evaluated contact mesh. Recheck them after topology edits.

To debug the original scene without changing its rules, run this from `studio/`.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/skywell.json >/dev/null
  node -e 'console.log(JSON.stringify({...require("./examples/replays/skywell.json"),stride:100,stop:{kind:"support",entity:"pip",phase:"begin",ground:"deck",triangles:[10,11]}}))' | npm run -s x trace_game -
)
```

The replay stops at tick 68 on triangle 11 even though the sample stride is 100. Rule timeline entries include `support` with the same event fields as the [physics breakpoint](PHYSICS.md#walking-characters).

### Walker pushes

The [Rust player and CLI](../native-agent/README.md#stop-on-a-push) share this rule. For Rust replay breakpoints pass the stop object in `replay_game.trace.stop`.

A rotating gate can move a walker even though two kinematic bodies have no rigid impact impulse. This rule scores when the gate pushes the player at least 10 mm in one physics tick.

```json
{
  "on": { "type": "walkPush", "entity": "player", "source": "gate", "minDistanceMm": 10 },
  "actions": [{ "type": "score", "amount": 1 }]
}
```

Use `{"kind":"walkPush","entity":"player","source":"gate","minDistanceMm":10}` as the `stop` in `simulate` or `trace_game`. Both check every tick even when the sample stride skips the event. A matching rule timeline entry contains `push` with the same measurements. Omit `source` to take the first qualifying obstacle in controller processing order. Each obstacle must independently reach the threshold. Omit `minDistanceMm` for any positive push. Each rule can fire at most once per tick.

The [walker tests](../tests/walk.test.ts) check that an 11 mm push triggers a 10 mm rule and leaves a 12 mm rule inactive. See [walking characters](PHYSICS.md#walking-characters) for the SDK fields.

### Fiber contact

[First Touch](../examples/brush-game.ts) uses this rule to win when the plate touches any bristle. Its [replay](../examples/replays/brush-game.json) moves right and wins on tick 44. An idle player scores zero.

```json
{
  "on": { "type": "strandSolid", "entity": "brush", "body": "shoe" },
  "actions": [{ "type": "score", "amount": 1 }]
}
```

The layer must list the owner in `dynamics.solidContacts`. Omit `body` to accept any configured owner. A rule matches once per tick with a recorded sweep or projection contact, even if multiple links touch. Set `once: true` on the rule for a single award across ticks. The SDK's `world.strandSolid(layer, body?)` returns a matching owner or `undefined`. A `strandSolid` breakpoint reads the same record in simulation and game traces.

### Beam triggers

In [Switchline](GAME.md#switchline), a gate awards a point when the orb enters its beam. The gate uses the visible strip’s own center line. Moving, rotating or resizing the strip also moves or resizes the trigger.

```json
{
  "on": {
    "type": "rayTransit",
    "query": {"part": "gate0", "axis": "y"},
    "target": "orb"
  },
  "once": true,
  "actions": [
    {"type": "enable", "target": "gate0", "value": false},
    {"type": "score", "amount": 1}
  ]
}
```

A part query runs from the minimum to the maximum of the scaled mesh bounds along local `x`, `y` or `z`. The other two coordinates stay at the center of the bounds. The beam has zero thickness. Use a rigid sensor volume when the strip’s width should also count. The optional `layers`, `exclude` and `includeSensors` filters work on both forms of query.

- Reference a fixed visual, a rigid body, or a strip attached to a rigid body. The mounted beam follows the body and respects its collision filters. To animate the strip, drive a kinematic body and attach the strip with a fixed local transform. Independently animated visuals, deforming parts, wheel visuals and spring connectors cannot supply a beam.
- The strip’s visibility at the start of the tick determines whether its trigger can fire. Hiding the strip during a rule takes effect for crossings on the next tick.
- For a beam without a visual, supply an explicit ray such as `{"origin":[-36,-29,4],"direction":[0,1,0],"maxDistance":22}`. This covers the same segment as the original first gate.

Each trigger watches one [finite beam](PHYSICS.md#beam-crossings-between-physics-samples). Use a world origin or mount the beam with `from` and `space`. The optional `target` restricts the search to that rigid body and its compound members. A nearer object does not block a crossing. For line of sight, add a ray probe.

The physics step records the first entry independently for each rule. A continuing overlap does not fire again. Rules run in scene order after the step, so earlier actions can affect later probe conditions while the recorded crossings stay fixed. The rule timeline in `trace_game` includes `transit.fraction`, `transit.substep` and `transit.hit`. You can use a separate debugger beam at the same time.

### Rule probes

A rule can check a line of sight or an entire swept volume before applying actions. In [Light Relay](GAME.md#light-relay), this rule scores only if the west relay is the nearest eligible body.

```json
{
  "on": { "type": "action" },
  "once": true,
  "probe": {
    "kind": "ray",
    "query": { "from": "orb", "direction": [0, 1, 0], "maxDistance": 60, "layers": ["shield", "signal"] },
    "expect": "hit",
    "target": "west"
  },
  "actions": [
    { "type": "enable", "target": "west", "value": false },
    { "type": "score", "amount": 1 }
  ]
}
```

- To check a sight line through openings in rigid geometry, add `"surface":"mesh"` to the ray probe query. [Mesh measurements](PHYSICS.md#measure-triangle-meshes) report the intersected triangle.
- Use `kind: "ray"` with one [ray](PHYSICS.md#measure-surfaces-with-rays) or `kind: "cast"` with one [shape query](PHYSICS.md#sweep-a-shape). The latter supports margins, stationary volumes and constant-velocity forecasts. Omit `verify` in rules. Request verification separately through `trace_game.casts`.
- Use `expect: "hit"` for any hit. An optional `target` checks the nearest body's name after filtering. Other eligible bodies can obstruct it. Use `expect: "clear"` without a target for an unobstructed path. A disabled source blocks either check.
- The query runs when the trigger and earlier conditions pass. It sees the live world including resets, filter changes and disabled objects from earlier rules in the same tick. Directions use world axes by default. Set `space: "local"` with `from` to follow a rotating body. Distances are in millimetres. For a [fan scan](PHYSICS.md#mounted-sensors-and-fan-scans), use the session or replay trace. A rule checks one ray or shape.
- Inspect the rule timeline entry's `probe.status` for `clear`, `disabled` or `hit`. A hit includes the SDK result under `probe.hit`. Stop on a failed check with `{"kind":"rule","index":0,"decision":"probe"}`. Each evaluated rule runs its own query, so prefer action or boundary triggers when a per-tick scan is unnecessary.

### Joint crossings

React to a physical measurement on either backend. For example, [Return Trip](GAME.md#return-trip) turns the shuttle around as it passes the ivory line on its way home.

```json
{
  "on": { "type": "joint", "joint": "shuttle", "metric": "travelMm", "direction": "falling", "at": 4 },
  "actions": [{ "type": "motor", "joint": "shuttle", "target": 32 }]
}
```

Use the same fields with `"kind":"joint"` in a `simulate` or `trace_game` stop. The agent receives the first crossing's tick, `previous` and `value`, even between sampled frames. Each matching rule decision in the game timeline includes a `crossing` with the same measurements, including when a score or contact condition blocks the action.

| Measurement | Applicable joints |
| --- | --- |
| `gapMm` | All. For sliders this is lateral error. |
| `travelMm`, `speedMmS` | Slider, signed along its axis |
| `angleRad`, `speedRadS` | Hinge, signed around its axis |
| `axisErrorRad` | Hinge and slider |
| `rotationErrorRad` | Fixed and slider |

`rising` starts strictly below the threshold and ends on or above it. `falling` reverses the comparison. A joint resting on the mark does not repeat the action. Hinge angles follow the shorter arc through ±π, so passing the seam does not count as crossing zero. The default `sampling` is `"tick"`. For quick reversals add `"sampling":"substep"` to the trigger or stop. This checks each configured physics substep and reports the first match per watch per tick with a one-based `substep`. This mode skips internal subdivisions.

For fast motion, use `"sampling":"solver"` to also read each native subdivision and each Rapier adapter step. The engine samples the final boundary after strand reactions. A match includes one-based `substep` and `subdivision` indices. Subdivision numbering restarts each substep. The values `fromFraction` and `fraction` bound the crossing within the whole tick. Multiply each by the tick duration to get elapsed seconds from the tick start. For example, a hit between 0.5 and 0.75 in tick 2 with dt 0.02 occurred between simulation times 0.030 and 0.035 seconds.

Watches add observation cost and leave the integration schedule unchanged. Native can run just one interval when CCD is disabled. Rapier’s private CCD stages remain invisible. Increase configured substeps when the bounds are too wide.

A single tick can satisfy separate rising and falling rules. The `previous` and `value` fields bracket the matching interval. The frame and game actions still use the completed tick. Rules run in declaration order even if their substeps differ. Keep rotation below half a turn per sampled interval. A reversal entirely within one interval can still be missed. Compare resolutions with [refine_physics](PHYSICS.md#check-timestep-sensitivity).

For a live SDK world, pass `jointWatches` to `openPhysics`. Read by zero-based watch index after each step. Each call gives a snapshot or `undefined` if the watch did not trigger in the latest tick.

```ts
const world = await openPhysics(frame, {
  jointWatches: [
    { joint: 'shuttle', metric: 'travelMm', direction: 'rising', at: 54, sampling: 'substep' },
  ],
})
try {
  for (let tick = 1; tick <= 260; tick++) {
    world.step()
    const crossing = world.jointCrossing(0)
    if (crossing) console.log(tick, crossing)
  }
} finally {
  world.free()
}
```

Each rule sees the motion between the beginning and end of the physics step, after player controls and before rule actions. Disabled joints are ignored. A reset between steps does not count as motion. Rules run in order, so an earlier rule can still affect a later score condition.

### Motor actions

To verify a rule-driven motor change, use [joint replay](../verification/README.md#replay-joint-controls-from-a-game) on a native scene. Include both the event tick and the following tick in `jointCertificate`.

Use `{"type":"motor","joint":"slide","target":20}` to retarget an existing [motor](PHYSICS.md#mechanical-joints-and-motors). A rule changes the target after the current physics step. The next step uses the new value. This emits a `motor` event with the joint ID in `entity`. To inspect the action tick use `"stop":{"kind":"event","type":"motor","entity":"slide"}` in `trace_game`. In a prefab, use the expanded joint name. The [Dial Catch replay](GAME.md#dial-catch) illustrates a position command on a rotating slider.

## Change collisions during play

[Prism Lock](../examples/prism-lock.json) uses [collision layers](PHYSICS.md#collision-layers) to let a player pass through one color at a time. Roll right until the pearl touches the coral field. Keep pushing right and tap Space or Action. Release and tap again at the mint field. Both barriers remain visible. Each pair of lamps turns off after its switch fires. Reach the gold star to win.

```json
{
  "on": { "type": "action" },
  "touching": ["pearl", "coral_field"],
  "actions": [
    { "type": "collisions", "target": "pearl", "collidesWith": ["default", "foam"] }
  ]
}
```

The target must have a rigid body or cloth simulation. Omit `collidesWith` to restore its original filter. Contact triggers and touching guards use the contacts gathered before actions on this tick. Changes apply to physical movement on the next tick. For example, the first switch keeps the floor and mint field solid. The second switch makes coral solid again. Re-enabling collisions while overlapping can push the body out of the surface.

Each such action emits a `collisions` event. Session and play results include active lists by name in `collisionOverrides` when present. Trace samples include `collidesWith` on watched objects with overrides. This example stops after the first switch at tick 121, then packages the full [recording](../examples/replays/prism-lock.json).

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/prism-lock.json
  node -p "JSON.stringify({...require('./examples/replays/prism-lock.json'),stop:{kind:'event',type:'collisions',entity:'pearl'}})" | npm run -s x trace_game -
  node -p "JSON.stringify({replay:require('./examples/replays/prism-lock.json')})" | npm run -s x package_game -
)
```

## Impact rules

Use `contact` to respond to the start of touching. Use `impact` to respond to a measured impulse. For example, the middle pad in [Tempo](../examples/tempo.json) accepts a controlled return.

```json
{
  "on": {
    "type": "impact",
    "entity": "pulse",
    "other": "echo",
    "minClosingMmS": 12,
    "maxClosingMmS": 40
  },
  "once": true,
  "minScore": 1,
  "actions": [
    { "type": "enable", "target": "echoCap", "value": false },
    { "type": "score", "amount": 1 }
  ]
}
```

Supply distinct rigid body names in either order. At least one must be dynamic. Name a compound by its root. A response with positive normal impulse qualifies when its fastest loaded point approaches within the specified speed range and its total normal impulse falls within `minNormalImpulseKgMmS` and `maxNormalImpulseKgMmS`. Bounds include both endpoints. Omitted minima default to zero and omitted maxima are unbounded. A resting support can transfer momentum on successive ticks. Set a minimum speed to ignore slow contacts.

[Tempo](../examples/tempo.json) sets `physics.bodies.pulse.rotationAxis` to `z` so the puck can spin without tipping. To run the [same inputs](../examples/replays/tempo.json) on Rapier, remove the native-only `physics.contactTiming` field and set `physics.backend` to `rapier`. The [replay test](../tests/impact-rules.test.ts) keeps the original cylinder and speed thresholds on both engines.

Each rule retains its first qualifying response per tick. The solver checks the bounds together on each response, so separate bounces cannot add up to pass a threshold. After physics, normal rule order and guards apply. The `once` guard restricts the rule to one successful activation per session. A rule entry in `trace_game` includes the matching [impact](PHYSICS.md#ordered-impulse-log), even when a guard prevents the action. Use a rule breakpoint to inspect it. The optional impulse log has independent filters and pagination.

### Play Tempo

Build the standalone game with the commands below. Drive the white puck with the arrow keys or WASD. Hit the single-dot mint pad on the right at speed. Reverse toward the two-dot amber pad and release Left at the gold line to coast. When the pad turns white, steer up to the three-dot pad. Holding Left through the amber strike sends the puck in too fast.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/tempo.json
  node -p "JSON.stringify({...require('./examples/replays/tempo.json'),stop:{kind:'rule',index:1}})" | npm run -s x trace_game -
  node -p "JSON.stringify({replay:require('./examples/replays/tempo.json')})" | npm run -s x package_game -
)
```

The [recording](../examples/replays/tempo.json) scores at ticks 136, 391 and 543 on native and 137, 392 and 544 on Rapier. The native breakpoint at the second pad reports about 23.58 mm/s closing speed and 27.24 kg·mm/s normal impulse. Open the packaged HTML offline to watch the replay or take control.

## Compare game replays

Use `compare_game` to check whether changing physics shifts the timing of an existing game. Both sessions start at spawn and consume the same axes and button states.

An optional [ballistic watch](PHYSICS.md#check-a-trajectory-against-gravity-and-rebounds) compares each run with an ideal trajectory over the shared ticks from zero through `comparedTicks`. Each uses its own measured initial state. Inspect `ballistic.original` and `ballistic.against` independently of `matched`, which still measures replay agreement. The watch covers the main input recording only. For a native entry scene use `"against":{"backend":"rapier","contactTiming":null}` to explicitly remove the native option in the second session. Omitting the override preserves the authored timing. Set `against` to `{}` for a repeatability check, or supply a different `backend`, `substeps`, or both. Any temporary `changes` apply to both sessions first. The SDK also exports `compareGame(evaluate(scene), options)`.

The second motor reversal in [Return Trip](GAME.md#return-trip) illustrates why matching win screens can be misleading.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  node -e 'console.log(JSON.stringify({...require("./examples/replays/return-trip.json"),press:2,from:642,through:706,backends:["rapier"]}))' |
    npm run -s x time_action - > "$AGENTIC3D_HOME/window.json"
  node -e '
    const { revision, shared, selected, replay } = require(process.env.AGENTIC3D_HOME + "/window.json")
    console.error({ shared, selected })
    if (!replay) throw Error("No shared action")
    console.log(JSON.stringify({ revision, ...replay, against: { backend: "rapier" } }))
  ' | npm run -s x compare_game -
)
```

In this search both engines won for second presses from ticks 643 through 699. Tick 700 worked only on native. The selected tick 671 gave both engines four points. Rapier scored earlier on tick 205, then won on tick 893, one tick after native. The car's peak position difference was about 0.667 mm.

- `firstSignal` gives the first difference in ordered game events and rule decisions. Its index starts at zero within the tick. A null side means it had no corresponding entry. `firstOutcome` identifies the first difference in score, status or tick count.
- `watch` selects up to 16 objects and defaults to the player. `firstPose` reports the first visibility flag change between runs or difference exceeding `positionMm` (default 0.001) or `orientationRad` (default 0.0001). `peaks` retains the largest differences even below these thresholds.
- Poses are compared at spawn and every common tick through `comparedTicks`. If one game ends first, the other continues to completion or input exhaustion. Read both final statuses. A matched pair can include two losses or two unfinished games.
- `matched` covers these observations only. It does not compare every solver variable, vertex, contact or rendered pixel. An unsupported configuration fails the request.

### Check event order and timing

Set `maxSignalShift` in `compare_game` to compare ordered rule decisions and events across tick boundaries. The optional `signalComparison.matched` checks that the same signals occur in the same order and each moves by at most that many ticks. The top-level `matched` still uses strict per-tick comparisons. A value of zero requires identical signal timing.

The comparison matches rule index and decision, or event type and both entities. It includes decisions that skipped actions. It compares the whole recording up to each session's end, independent of trace pagination. `firstMismatch.index` starts at zero across the entire run. `peakShift` gives the maximum absolute shift and `peak` locates the first such change. A changed sequence makes both peak fields null because later signals may no longer correspond. This check allows up to 100,000 signals per session and fails explicitly above that limit.

With Return Trip open, compare the default and exponential drives.

```sh
node -e '
  const replay = require("./examples/replays/return-trip.json")
  const against = { predictTravel: { shuttle: "exponential" } }
  console.log(JSON.stringify({ ...replay, against, maxSignalShift: 2 }))
' | npm run -s x compare_game -
```

Both runs emit 21 signals. Rule zero fires at tick 644 in the original and 641 in the variant at index 10. The comparison rejects this three-tick shift even though the victory moves by only one tick.

To trace the second run in detail, use the same recording with `trace_game` and `"changes":{"solver":{"backend":"rapier"}}`. This patch also works with `play`, `package_game` and `edit`. It preserves body definitions and accepts a substep count. To test a native velocity motor, use `"solver":{"predictTravel":{"shuttle":"exponential"}}` or set the named motor to `false` to restore default integration. This setting applies to top-level joints. Use the [free slider reference](PHYSICS.md#check-a-slider-against-free-motion) to measure travel and speed errors through game-driven reversals. If the patch also replaces `physics`, solver settings apply to the replacement. Only `edit` saves the change.

### Compare a range of press timings

Add `actionRange` to `compare_game` to test how a solver change affects nearby inputs. The original recording still runs unchanged. Each extra pair starts at spawn with the same steering and one retimed press. Use `from` and `through` for the inclusive start ticks. Set `press` to select an existing press by its one-based index when there are several. With no recorded press, omit `press` to insert one. Set `hold` for the new duration (default one tick).

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/return-trip.json >/dev/null
  node -e '
    const replay = require("./examples/replays/return-trip.json")
    const actionRange = {press:2, from:699, through:700}
    console.log(JSON.stringify({...replay,actionRange,against:{backend:"rapier"}}))
  ' | npm run -s x compare_game -
)
```

The original recording won on both engines. At tick 699 both still won. At tick 700 only native won. In `actionComparison`, `lostWins` contains the interval 700–700. Reversing the engines gives the same interval in `gainedWins`.

- Every extra pair checks final status and score, and whether only one session ended before the requested press. Set `actionRange.maxTickShift` to bound the difference between final ticks. Top-level `maxSignalShift` also checks the ordered events and decisions of each pair.
- `different` groups failing start ticks. `firstMismatch` gives the earliest start, both outcomes and failure reasons. Set `actionRange.includeReplay` to true to return the first failing recording in `actionComparison.replay`. Pass its inputs to `trace_game` or use the recording as `package_game.replay`. In `compare_game`, pose and motor trajectory checks apply to the original recording. To enforce mechanical limits across all press timings, use the [drive tuning sweep](PHYSICS.md#check-motion-throughout-an-action-range).
- `conflicts` lists skipped starts that would merge with another press. `tested` counts the remaining starts. `unreached` lists pairs where both sessions ended before the press. An entirely conflicting range raises an error. A range in which no pair reached the press fails the comparison.
- A range failure also makes the overall `matched` false. The maximum is 256 candidate starts and 240,000 total requested replay ticks, including both original runs and both sides of every tested start.

## Find an action window

Give `time_action` the movement you want to keep and the range of ticks where a jump, switch press or brake might work. It starts each trial from spawn and runs the actual sandbox rules. The same command is available from the CLI, MCP and `studio.call`. Use `timeAction(evaluate(scene), options)` directly in the SDK for an in-memory scene.

Try [Beacon Steps](GAME.md#beacon-steps) with only rightward movement. This searches 24 possible jump ticks, then packages a verified replay.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/beacon-steps.json >/dev/null
  npm run -s x time_action '{"inputs":[{"x":1,"y":0,"ticks":147}],"from":47,"through":70,"substeps":[2,4,8]}' > "$AGENTIC3D_HOME/search.json"
  node -e '
    const { revision, changes, shared, selected, replay } = require(process.env.AGENTIC3D_HOME + "/search.json")
    console.error({ shared, selected })
    if (!replay) throw Error("No shared window")
    console.log(JSON.stringify({ revision, changes, replay }))
  ' | npm run -s x package_game -
)
```

The character wins on ticks 49–67 at all four resolutions, matching the [independent jump calculation](PHYSICS-COVERAGE.md#reproduce-the-jump-timing-check). The command chooses tick 58. In the exported HTML, select **Watch replay**. To inspect the same run with `trace_game`, pass `{ revision, changes, inputs: replay.inputs }`.

- `from` and `through` are inclusive, one-based recording ticks. `hold` defaults to one tick and must fit the recording even at the last candidate. The movement axes and recording length stay fixed.
- A recording with no press gains one. With one existing press the command replaces it. With multiple presses, set `press` to the one-based press number. A press lasts until release, even across changes of direction. Other presses keep their original ticks. Candidates overlapping or adjoining them appear in `conflicts` and do not count toward `tested`.
- Each level tests one backend, substep count and payload. The search includes the authored settings and every combination with the additional `backends` and `substeps` you request. Each `baseline` omits the chosen press. Check whether it already succeeds before concluding that the press mattered. By default `hit` is the win tick. An optional zero-based `rule` targets its first firing at or after the press, even if the game later loses. A null hit means the target was missed.
- `shared` intersects the successful press ticks across levels. The command chooses the earlier midpoint of the widest interval, preferring the first interval on a tie. Both `selected` and `replay` are null if no candidate succeeds everywhere. These results apply only to the tested inputs and physics settings.
- The limit is 256 candidate ticks and 240,000 total replay ticks including controls, calculated before early finishes or conflicts. Narrow the range or shorten the recording if needed.

#### Find a winning input across payloads

Add up to eight `payloads` maps to `time_action`. Every map overrides the total mass in kg of named dynamic bodies for one additional set of runs. The command starts each set from the same scene after applying any `changes`. The original masses are always included. Each additional set repeats all backend and resolution combinations, including their control replays, and counts against the tick budget. The corresponding levels identify the overrides in `massesKg`.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/weighted-rotor.json >/dev/null
  npm run -s x time_action - < examples/requests/rotor-window.json
)
```

The [brake search](../examples/requests/rotor-window.json) checks ticks 22–39. The original pair of 1 kg weights wins across that entire interval. The 0.96 kg pair wins on ticks 22–36, and the 1.04 kg pair wins on ticks 28–39. Their intersection is 28–36. The selected press on tick 32 wins on ticks 130, 128 and 132 respectively. All three controls lose.

The returned `replay` contains only the shared controls. To package one additional payload use `{revision, changes: {...changes, massesKg: {...changes?.massesKg, ...level.massesKg}}, replay}`. To require a solver to win on every tested press, see [payload tuning](PHYSICS.md#tune-one-solver-for-several-payloads).

## Plan and drive a route

[Tide Gardens](../examples/tide-gardens.json) has three staggered barriers and round reefs. Steer the white pearl to the gold star using the arrow keys or the touch stick. For an autonomous run, use `navigate_game` from the CLI, MCP or `studio.call`. It plans on the current collider layout, steers the actual controller through the physics simulation and returns a replay. You can inspect a plan without driving by setting `maxTicks` to zero.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/tide-gardens.json
  npm run -s x navigate_game '{"floor":"deck","target":[76,0],"margin":1.5}' > "$AGENTIC3D_HOME/plan.json"
  node -p "JSON.stringify(require(process.env.AGENTIC3D_HOME+'/plan.json').replay)" | npm run -s x play -
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/plan.json').replay})" | npm run -s x package_game -
)
```

- Supply a horizontal fixed box as `floor` and a world XY `target` in mm. Use a spherical player with a movement controller or an upright [walking character](#route-a-walker-over-terrain). The default extra `margin` is 1 mm beyond its radius. Set `tolerance` to adjust the arrival radius, initially 0.5 mm.
- Optional `inputs` run before planning. The measured start tick appears as `startTick`. The returned `replay.inputs` include this prefix. Pass them to another call for a second destination. Allow up to 12,000 additional ticks per call, default 2,400. The whole recording must fit 72,000 ticks.
- Check `plan.reason` first. A route with `found` has XY waypoints, total planned distance and clearance. A blocked start or target identifies the blocking body. A disconnected route has no waypoints and null distance. The command leaves the project unchanged.
- Check the observed `status`, `reached`, final XYZ `position` and remaining XY distance separately. A game can end before reaching the target center. In Tide Gardens the pickup triggers about 8 mm from the star. A valid plan can also time out if the controller cannot follow a turn. The steering logic slows near corners and does not press Action.
- The spherical controller planner assumes a continuous flat deck. It accounts for enabled bodies and current collision filters at the moment of planning. Moving obstacles can invalidate the route. Replan from a recorded prefix when needed. Use the timing option below for moving gates. Use [action timing](#find-an-action-window) to test a button press along the route.

Use the [saved recording](../examples/replays/tide-gardens.json) to reproduce the example. Run `node --import tsx tools/navigation-benchmark.ts` to change wall rotation, wall position and player speed across 27 courses per backend. The script replays every generated route and records contacts with obstacles.

## Route a walker over terrain

Use `navigate_game` to plan, simulate and record a sandbox walker. [Cinder Pass](GAME.md#cinder-pass) takes the scout between two ridges. Run the following in `studio/` to create a standalone game with the generated replay.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/cinder-pass.json >/dev/null
  npm run -s x navigate_game '{"floor":"terrain","target":[74,0],"margin":1.5}' > "$AGENTIC3D_HOME/plan.json"
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/plan.json').replay})" | npm run -s x package_game -
)
```

The player needs a kinematic `walk` configuration. A fixed floor may be a horizontal box or an upright [heightfield](MODELING.md#shape-definitions) with `contactSurface: "mesh"`. The tile may rotate about Z. The planner computes slopes from both triangles of each scaled cell. If either exceeds the walker's `maxSlope`, it excludes that cell. It merges adjacent runs into rectangles, expands them by the horizontal player radius plus margin, and routes through visible corners. A box walker uses its horizontal half-diagonal. Other obstacles are considered across the full range of terrain elevations. The returned `plan.terrain` gives the slope limit and number of merged barriers. Distance is measured in XY.

The route is conservative. Narrow openings and partly walkable cells can be excluded, and a fragmented grid can exceed the 512-node visibility limit. Walking navigation does not jump, plan across separate decks or search for moving-gate pauses. Use the simulated outcome to check progress. In Cinder Pass the goal sensor triggers before the center arrives, so `status` is `won` while `reached` is false. To test an impassable ridge without editing history, repeat the call with `"changes":{"heightEdits":{"pass":[{"x":9,"y":0,"width":1,"height":11,"fill":1}]}}`. The planner reports `disconnected` and takes zero steps.

## Search for jumps along a route

Use `jump_route` with a sandbox walking player that has positive `jumpSpeed`. Give a target XY in millimeters and optionally an ordered `via` list of intermediate XY points. It follows straight segments and searches for action presses using the actual game. For example, [Beacon Steps](../examples/beacon-steps.json) needs a jump between separate platforms.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/beacon-steps.json >/dev/null
  npm run -s x jump_route '{"target":[66,0]}' > "$AGENTIC3D_HOME/jump.json"
  node -p "JSON.stringify(require(process.env.AGENTIC3D_HOME+'/jump.json').replay)" | npm run -s x play -
)
```

The CLI, MCP and SDK command accept temporary scene changes. The SDK also exports `jumpRoute(frame, options)`. Optional `inputs` run before steering in every trial. All reported ticks include the prefix. On Beacon Steps the control falls, presses at ticks 49–67 succeed and the selected press at 58 lands on pier4 at 89. The pickup ends the game before the player reaches the target center.

For moving platforms, add `"timing":{}` to retry with neutral input immediately before each scheduled takeoff. The default `stride` adds six ticks per retry up to `maxWait` of 60 ticks per jump. Each round tries zero delay first. The chosen round's `wait` is included in the recording, the absolute press ticks and the movement budget. Waiting can move a player riding a platform. The [ferry test](../tests/jump-route.test.ts) walks for 18 ticks, waits six and presses on tick 25 to land on tick 56.

To check portability, pass `{"target":[66,0],"backends":["native","rapier"],"substeps":[1,2,4,8]}`. The planner includes the original settings and removes duplicates. It steers once per candidate in the original scene. All other configurations replay those exact inputs until the recording ends or the game finishes.

- `search.verified` requires success in every tested configuration. An original win must remain a win everywhere. For a grounded arrival, each replay must win or reach the final XY tolerance while grounded without losing. `search.levels` shows each outcome. `rounds[].successful` contains shared press windows and `rounds[].levels` breaks them down by configuration. A `variant-mismatch` retains an original success for diagnosis. These checks cover only the tested configurations. Check `status`, `reached`, `ground` and `remaining` separately. A game may end in the air. Each new press reports its tick, maximum sampled rise in mm and the first subsequent grounded tick if observed. Action can trigger game rules as well as jumping.
- The first trial walks without new presses. For each failed crossing the search tries recent grounded ticks, including tick 1 at spawn when available. It chooses the middle of the widest successful window. If another obstacle remains, it explores landed jumps in order of grounded progress. When the next crossing fails, it can revisit earlier takeoffs. `search.backtracks` counts switches to alternative branches. The returned rounds describe only the selected route. Attempts and simulation ticks include discarded branches. Searches can still miss solutions requiring a different heading, a pause outside the tested takeoffs or an intermediate landing without forward progress.
- Defaults are 600 additional ticks per trial, 128 attempts including the control, three new jumps and 0.5 mm arrival tolerance. The default lookback uses the estimated level flight time capped at 128 ticks. Use `lookback`, `maxTicks`, `attempts`, `maxJumps` and `tolerance` to adjust the search. Steering stops after three consecutive stationary blocked ground ticks. The 240,000 tick budget includes all configurations and repeated prefixes. Each attempt must fit at its maximum length before starting. On failure the replay shows the selected partial route. A failed search does not prove the route impossible.

[Regression tests](../tests/jump-route.test.ts) include a mesh opening, a stair approach, two consecutive gaps, a low wall with and without a ceiling, and a target above empty space.

## Time a route through moving gates

In [Tidal Crossing](../examples/crossing.json) the direct path is clear at spawn. One gate slides across it before the pearl arrives. Use `navigate_game` with `timing: {}` to test the route in the chosen physics engine and search for pauses before moving obstacles. Omit `timing` for a single attempt based on the starting geometry.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/crossing.json
  npm run -s x navigate_game '{"floor":"deck","target":[50,0],"timing":{}}' > "$AGENTIC3D_HOME/plan.json"
  node -e "const r=require(process.env.AGENTIC3D_HOME+'/plan.json'); console.log(r.status, r.timing.reason, r.timing.pauses); if(!r.timing.verified)process.exit(1)" || exit 1
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/plan.json').replay})" | npm run -s x package_game -
)
```

The timed planner leaves kinematic obstacles out of the planar graph and lists them in `plan.deferred`. It replays the same input prefix in a fresh session for each candidate. A player contact with a deferred body ends the candidate. The next attempt brakes before that contact and holds neutral controls. If a gate reaches the player during a pause, the search moves the braking point earlier. It keeps previous successful pauses while testing later crossings.

- `timing.stride` sets the retry increment in simulation ticks, default 6. Smaller increments can find narrower gaps at the cost of more attempts. `timing.lead` sets how early to brake in ticks. The default covers four controller response time constants.
- `timing.attempts` defaults to 64 and accepts 1–128. Each candidate gets the same `maxTicks` movement budget including pauses. The search stops if reserving another full candidate including the prefix would exceed 240,000 simulated ticks.
- Check `timing.verified` before using the recording. It means the tested continuation won or reached the XY target without losing or registering a player contact with a deferred body. A win may precede arrival at the exact target. The margin applies to the spatial graph. The timing test checks actual solver contacts with the moving bodies. It does not prove extra clearance around them.
- Each entry in `timing.pauses` names the body and the number of neutral ticks. The `after` offset counts elapsed ticks since the end of the prefix, including previous waits. `timing.trials` lists absolute end ticks and any impact. `timing.simulated` adds all trial lengths including repeated prefixes.
- On failure `replay` contains the last tested candidate, which may stop at impact. Inspect `timing.reason` for a blocked route, loss, unsafe wait or exhausted budget. A plan-only call reports no timing verification. By default the search adjusts pauses on one path. Enable [rerouting](#reroute-around-moving-obstacles) to try detours.

The [saved recording](../examples/replays/crossing.json) waits 66 ticks at the first gate and 24 at the second. The earlier 60/30 timing grazes the first gate during tick 179 on the native backend. A [regression test](../tests/navigation.test.ts) disables that collision to recover the free path. Both endpoints clear the corner, yet the horizontal segment passes about 0.00014 mm inside the pearl radius. The revised route wins on both solvers at tick 542.

Run `node --import tsx tools/navigation-benchmark.ts --timed` to compare timed and ordinary planning at four speeds and eight starting phases per solver. Each generated recording runs again in a separate session that tracks player contacts.

## Reroute around moving obstacles

[Harbor Shift](../examples/harbor-shift.json) has three moving ferries. The outer two always block the center line. The middle one crosses the entire channel, leaving a temporary opening at either end. The player must steer around the outer ferries and time the middle crossing.

Use `timing.reroute` to let `navigate_game` change its path after a collision. It runs the candidate in the selected physics engine, then tries a route around the area the blocking body occupies over the next `maxTicks` ticks. The planner retains previously accepted detours and recomputes pauses for the new route. If the obstacle's motion covers the whole channel, the planner keeps the previous path and searches for a safe pause.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/harbor-shift.json
  npm run -s x navigate_game '{"floor":"deck","target":[74,0],"margin":2,"timing":{"reroute":true}}' > "$AGENTIC3D_HOME/route.json"
  node -e "const r=require(process.env.AGENTIC3D_HOME+'/route.json'); console.log(r.timing.detours,r.timing.pauses); if(!r.timing.verified)process.exit(1)" || exit 1
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/route.json').replay})" | npm run -s x package_game -
)
```

- `timing.detours` reports the body, trial that triggered the search, geometric outcome and proposed path length. A rejected detour reports any ticks needed to replay the prefix as `probeTicks`. These count toward the simulation budget along with the trial lengths.
- `plan.swept` lists the world-space bounds included in the final path. The planner still checks every body in `plan.deferred` for actual contact during simulation, including bodies with accepted detours.
- Each blocker gets one detour attempt, with up to 16 different blockers. The search uses conservative boxes sampled at fixed ticks. It can overlook a shorter route or a path through the box at a different time. The final recording contains ordinary movement inputs. Run the command again to adapt to a changed scene or input prefix.

The [recorded route](../examples/replays/harbor-shift.json) goes around both outer ferries and brakes for the middle one. Run `node --import tsx tools/navigation-benchmark.ts --reroute` to compare rerouting with pauses alone across four speeds and eight starting phases on each backend.

## Steer from live measurements

The [Prism controller](../examples/prism-agent.ts) reads one [forward ray](PHYSICS.md#measure-surfaces-with-rays) on every simulation tick. It holds right and pulses Action when the nearest solid face reaches the pearl's radius, allowing 0.02 mm of contact tolerance. After the switch changes the filter, the same ray can see the next barrier. This example assumes a straight course and a spherical player.

Generate an input recording from the external controller and verify its first switch. The offline package embeds the recording. The controller itself runs in the SDK process.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/prism-lock.json
  node --import tsx examples/prism-agent.ts > "$AGENTIC3D_HOME/route.json"
  npm run -s x play - < "$AGENTIC3D_HOME/route.json"
  node -p "JSON.stringify({...require(process.env.AGENTIC3D_HOME+'/route.json'),rays:[{from:'pearl',direction:[1,0,0],maxDistance:200}],stop:{kind:'event',type:'collisions'}})" | npm run -s x trace_game -
  node -p "JSON.stringify({replay:require(process.env.AGENTIC3D_HOME+'/route.json')})" | npm run -s x package_game -
)
```

Use `node --import tsx tools/prism-benchmark.ts` to vary two barrier positions and four controller speeds. For each solver the benchmark first records a run of the original scene. It compares replaying those inputs, extending the same inputs with rightward motion to 1,200 ticks, and recording fresh inputs using distance feedback within the same budget. Each line of JSON includes individual results and win counts. The benchmark measures adaptation on this course only.

## Live SDK control

```ts
import { readFileSync } from 'node:fs'
import { createSession, evaluate } from './src/sdk.js'

const frame = evaluate(JSON.parse(readFileSync('examples/orchard.json', 'utf8')))
const run = await createSession(frame)
try {
  for (let tick = 0; tick < 190; tick++) run.step({ x: 0, y: 1 })
  const { score, hidden, events, transforms } = run.snapshot()
  console.log(score, hidden, events, transforms.moon.slice(12, 15))
} finally {
  run.free()
}
```

The snapshot contains world transforms of bodies and attached visuals, the hidden IDs, score, tick, status and the most recent 128 events. Read static transforms from the evaluated frame. The session owns the world until freed. A snapshot is an observation and lacks internal solver state. Replay the same input sequence on the same build to reproduce a run. Different solvers can take different paths.

The bundled player supports fixed, animated and following orthographic cameras, studio-style game lights, simple materials, one local input stream and a score HUD. Other game modes keep their own movement rules. Custom behavior types still require engine code.

## Debug a replay

Both backends can include an [ordered impulse log](PHYSICS.md#ordered-impulse-log). Its pagination and speed filters are independent of the rule timeline. This example isolates two fast impacts in Prism Lock, at ticks 80 and 309, while filtering out reactions against the deck.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/prism-lock.json
node -p "JSON.stringify({...require('./examples/replays/prism-lock.json'),impactLog:{limit:5,minClosingMmS:30}})" | npm run -s x trace_game -
```

Set `capture: true` on `trace_game` to return a request containing the original revision, inputs and final completed tick. The capture also includes any temporary scene edits. Pass `trace.capture` directly to `sample`, `render`, `movie` or `export` to reproduce the outcome with game rules, visibility and camera tracking. The request includes the recording, so leave capture off for smaller responses when reviewing only the trace. For rigid bodies without game rules use [simulation capture](PHYSICS.md#capture-a-simulation-tick).

Use `trace_game` through CLI, MCP or `studio.call` to inspect a sandbox revision without editing it. With Moon Orchard loaded, this command follows the moon and gate through the first unlock.

```sh
npm run -s x trace_game '{"inputs":[{"x":0,"y":1,"ticks":190}],"watch":["moon","door"],"stride":60,"stop":{"kind":"event","type":"disabled","entity":"door"}}'
```

The native example reaches the unlock on tick 143. The last sample shows score 1 and a hidden door. A breakpoint finishes the whole tick, including later actions, before sampling. Omit stop to run until the game ends or input runs out. An unmatched breakpoint returns null.

- A [violation breakpoint](PHYSICS.md#stop-on-a-failed-contact-check) stops a native replay on the first failed rigid contact check. Use `capture: true` to inspect the completed game tick and read `impactAudit` for coverage.
- Use a [beam transit breakpoint](PHYSICS.md#beam-crossings-between-physics-samples) to inspect a crossing within a tick, including a turning local beam or a rotating collider. The reported hit precedes the final game sample and can be hidden behind a nearer object.
- A [query breakpoint](PHYSICS.md#stop-when-a-probe-changes) can stop between samples when a single ray, a fan slot or a shape sweep enters range. For example, `{"kind":"ray","index":"any","phase":"enter","withinMm":25}` returns the first ray to cross the 25 mm threshold and its two readings.
- Event breakpoints can match either participant. A rule breakpoint such as `{"kind":"rule","index":0,"decision":"touching"}` stops when the jump trigger occurs without the required contact. Indices start at zero. The default decision is `fired`.
- Each rule reports how often it fired and how often a matching trigger was blocked. Only the first failed check counts, in order of once, minScore, touching and probe. A finish skips remaining rules.
- The timeline interleaves events and decisions in execution order. Follow nextOffset by repeating the same request with the returned revision and offset until nextOffset is null. Each page replays from spawn and includes the same totals and samples. The default page size is 256, with a maximum limit of 2048.
- Watch defaults to the player. Watch accepts up to 16 names. The 4096 sample budget counts watched poses, observed bodies, character states, sensor pairs, joints, rays and [shape casts](PHYSICS.md#sweep-a-shape) together. Each sample includes world matrices and visibility at tick zero, stride intervals and the last tick. Stride defaults to 30 and leaves event collection unchanged.

### Find a brief peak with a sparse trace

Pass `observe` with up to 16 dynamic body or walker names. Each returned sample includes `motion` and `appliedLoads` for those bodies. The top-level `peaks` records the first maximum magnitude and its tick for linear speed, angular speed, external force and external torque. Peak collection includes spawn and every completed tick, even with a large stride. Force and torque cover only [sustained loads](PHYSICS.md#sustained-forces) during the last integration. Motion reflects the state after game rules, including impulses and resets.

For [native self-collision](PHYSICS.md#cloth-self-collision), use `stop: {kind:"selfContact",entity:"ribbon",phase:"begin"}` and include the sheet in `watch` to sample its deformation.

To stop on either edge of a specific contact, pass `stop: {kind:'contact',pair:['moon','deck'],phase:'begin'}` or use `phase:'end'` for the first separation after contact. Pair order does not matter. The [same transition checks](PHYSICS.md#stop-at-an-impact-or-motion-threshold) run in standalone simulation. Game contact checks use the pair state that triggers the rules. Samples show the outcome after all actions on the tick, which can include a reset or change in collision filters.

A physics breakpoint adds its target to observation automatically and tests after every completed tick starting at tick 1. Choose `speedMmS`, `spinRadS`, `forceN` or `torqueNmm` with a positive inclusive threshold. The first match ends the replay and returns its magnitude and tick in `breakpoint`. This leaves the rule and event timeline unchanged through that tick.

With the generated Updraft scene loaded, run this from the studio directory.

```sh
node -p "JSON.stringify({...require('../Updraft replay.json'),stride:600,stop:{kind:'physics',entity:'part1',metric:'forceN',atLeast:0.01}})" | npm run -s x trace_game -
```

The action fires at tick 162. The load reaches 0.011 N at tick 163. For the entire replay replace `stop` with `observe:['part1']`. Stride 600 then returns two samples and the same peaks as all 433 samples at stride 1. Fewer samples reduce response size while the engine still simulates every tick.

## Record and take control

Open [Moon Orchard with a winning replay](../../Moon%20Orchard%20interactive%20replay.html). Choose **Watch replay** or **Take control**. While watching, press P to pause. Taking control keeps the simulated state and the exact inputs up to that point. It discards future commands from the active run. **Original replay** restores the embedded demonstration from spawn.

The standalone sandbox automatically records the simulation inputs in memory. Pause or finish to choose **Save replay**. **Watch** starts playback from spawn. **Open** reads a local recording up to 8 MB and starts a fresh run. A partial recording pauses at the last tick so you can continue playing. During playback Save exports the source recording. After takeover it exports the new run. Restart clears unsaved live inputs. A won or lost game ends recording on the terminal tick.

Each file has one `inputs` array with the same format as `play`. The recorder merges identical consecutive controls into runs of up to 600 ticks. A run can include fractional joystick values and held actions. Only the first 72,000 ticks are retained, equivalent to ten minutes at 120 Hz. Paused time consumes no ticks. The revision and tick count appear in the suggested filename. The recording contains no level data or compatibility check, so use the same project revision and physics backend for reproduction.

With Moon Orchard loaded, replay the [actual downloaded input](../../Moon%20Orchard%20winning%20inputs.json) through the CLI or embed the example route in a new standalone file.

```sh
npm run -s x play - < "../Moon Orchard winning inputs.json"
node -e "console.log(JSON.stringify({replay:require('./examples/replays/orchard.json')}))" | npm run -s x package_game -
```

The SDK and MCP accept `package_game` with optional `revision` and `replay` fields. Only sandbox games support this option. A recording must contain at least one tick. Without a bundled recording the game starts in live play.

## Capture an input replay

Use the same revision and inputs as `trace_game`. Pass the breakpoint tick to `sample` for an editable static scene or to `render` for a PNG. Tick zero is spawn. Omit tick to capture the end of the recording. Replay replaces both time and freeze. A terminal game holds its last pose.

From `studio/`, reproduce the [gate unlock](../../Moon%20Orchard%20unlock.png) and [winning movie](../../Moon%20Orchard%20replay.mp4) in an isolated workspace.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/orchard.json
  recording=$(cat examples/replays/orchard.json)
  unlock=$(node -p 'JSON.stringify({...require("./examples/replays/orchard.json"),tick:143})')
  npm run -s x sample "{\"replay\":$unlock}" > "$AGENTIC3D_HOME/unlock.json"
  npm run -s x render "{\"replay\":$unlock,\"width\":1440,\"height\":900,\"samples\":64,\"denoise\":true,\"toneMapping\":\"filmic\"}"
  npm run -s x movie "{\"replay\":$recording,\"width\":864,\"height\":540,\"fps\":24,\"samples\":12,\"denoise\":true,\"toneMapping\":\"filmic\"}"
)
```

In the SDK, iterate `gameFrames(scene, {inputs}, [0, 142, 143])` with `for await` for the visible world objects at nondecreasing integer ticks. The stream shares immutable geometry and releases the session on early exit. Call `freezeGame(scene, {inputs, tick:143})` to flatten visible parts into an editable assembly with world poses. This removes runtime settings, expands prefabs and converts generator output to shared mesh assets. The result needs at least one visible part and must fit normal scene size and coordinate limits. The saved game stays unchanged.

Capture uses the sandbox simulation and studio lighting. Camera, lighting and exposure tracks sample the actual session tick. Browser overlays, sound and the WebGL lighting rig are excluded. See [MP4 timing](MOVIE.md#sandbox-recordings).

## Timed lift in Updraft

A force action applies a [sustained load](PHYSICS.md#sustained-forces) to a dynamic entity. The event records the trigger tick. Integration begins on the next tick. Overlapping bursts add together.

```json
{"on":{"type":"action"},"actions":[{"type":"force","target":"part1","newtons":[0,0,0.01],"ticks":36}]}
```

In [Updraft](../examples/updraft.ts), the first tap at tick 162 raises the continuous lift from 0.001 N to 0.011 N for ticks 163 through 198. Read `session.snapshot().appliedLoads` to check timing. Replay taps at ticks 162 and 342 collect all three diamonds by tick 432 on both backends. The offline player hides the movement controls for games without a movement controller.
