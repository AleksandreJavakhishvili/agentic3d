# Drone Park

The civilian quadcopter trainer runs a fixed 120 Hz simulation with an interactive Three.js view or a headless runner. The HTML file works offline with WebAssembly and WebGL 2. No hardware connection is involved.

## Build and fly

From the repository root, install the [portable core prerequisites](PORTABLE.md) and run the following.

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run drone
```

Open `../Drone Park.html` and press **P** to replay the [example](../examples/drone.json). The aircraft starts at two metres with the motors running. Neutral input levels the aircraft and regulates vertical speed. Wind can still move it horizontally.

| Action                 | Keyboard       | Standard dual-stick controller |
| ---------------------- | -------------- | ------------------------------ |
| Forward and sideways   | W A S D        | Right stick                    |
| Climb and descend      | Up and Down    | Left stick vertical            |
| Turn                   | Left and Right | Left stick horizontal          |
| Camera and instruments | F and T        | On-screen buttons              |
| Pause and reset        | Space and R    | On-screen buttons              |
| Record and replay      | C and P        | On-screen buttons              |
| Help                   | H              | On-screen button               |

Record resets the flight and replaces the previous recording. Stop preserves it. Reset leaves the recording intact. JSON downloads the settings and run-length encoded control inputs. The recording limit is ten minutes. The player pauses on focus loss and caps frame catch-up, so replay timing is measured in simulation ticks.

Open `../Drone Weather.html` to compare 100 ten-second flights with neutral controls. Change the plotted measurement to reorder the table. Download JSON for the settings and per-case results. The example varies wind direction, magnitude, gust amplitude and seed together. It measures this simulated course and cannot establish real aircraft performance.

## Agent interface

Use the same commands through the CLI, MCP or `openStudio().call`. Run `npm run core:build` after any Rust changes. No command below edits project history.

```sh
npm run -s x drone_simulate - < examples/drone.json
npm run -s x drone_simulate '{"engine":"wasm","stride":60,"config":{"wind":[1,0,0],"seed":7}}'
npm run -s x drone_sweep '{"cases":[{},{"wind":[1,0,0]},{"wind":[1,0,0],"gust":0.4,"seed":9}],"report":true}'
npm run -s x package_drone - < examples/drone.json
```

Pass downloaded flight JSON through either stdin command. The SDK also exports `droneSchema` and `createDroneSession` for single-step WASM control. Parse the JSON with `droneSchema.parse`, pass the WASM bytes and parsed config to the session, then call `step([right, forward, climb, yaw])`. Copy the live state before retaining a snapshot. The headless command exposes named telemetry.

A scene can store an optional `drone` object containing `config` and `inputs`. Use a normal versioned edit to replace that entire field or set it to null to clear it. Each command reads a pinned revision or the current head. Explicit config and input arguments replace their respective saved fields. With no input segments, headless commands default to a ten-second hover and packaging starts without a recording. The training park uses its own metre-based obstacle list. It does not infer colliders from the studio's millimetre-scale artwork.

- Axes are X right, Y forward and Z up at the starting pose. Positions use metres, velocities use m/s and angular rates use rad/s. Positive yaw turns left. Quaternions are XYZW.
- Each input has integer ticks and four normalized axes in the range −1 to 1. Missing axes default to zero. Up to 72,000 total ticks are accepted.
- Settings include mass in kg, battery capacity in Wh, start position, wind velocity, gust amplitude and seed. Boxes are [center X, center Y, center Z, width, depth, height]. Pass an empty array to remove the default obstacles.
- Stride controls returned telemetry only. The simulator includes tick zero and the final tick, with at most 1,024 samples. Summary metrics use every tick. Altitude RMS measures deviation from the starting height. Distance is the total path length.
- Each sweep case supplies a new weather definition with calm defaults. The native runner uses up to eight worker threads, returns results in input order and shares the same Rust dynamics with the sequential WASM implementation. Limits are 256 cases, two million total ticks and 700,000 expanded control segments per request.

## Model and limits

The reusable [rigid body](../portable/src/dynamics.rs) integrates force, torque, inertia and rotation. [Shared components](../portable/src/components.rs) handle seeded wind, sensor observations, actuator lag and energy accounting. The [vehicle module](../portable/src/quad.rs) supplies the four motor positions, stabilization and a simplified power curve. Motor telemetry runs clockwise from front left. The existing Rapier and sphere backends remain independently available for other simulations.

The example and new commands with no supplied or saved config use enhanced physics. Explicit config objects without a physics field retain classic behavior for old recordings. Include `"physics":{}` in new configs to select enhanced defaults. Classic uses linear drag and a single frictionless 0.25 m sphere. Enhanced uses nine contact spheres, friction, restitution, angular impulses, adaptive contact steps, height-dependent wind, spatial gusts, quadratic drag, near-ground lift and battery voltage sag. The [scenario schema](../src/drone/scenario.ts) lists the ranges for density, resistance, lag, shear, noise and GPS interval. IMU observations have synthetic drift. The controller reads simulated body state directly. Trees and landing markings are decorative. There is no wake interaction or hardware calibration.

Press T to inspect telemetry and the WebGL adapter name if the browser discloses it. The name stays local and is omitted from recording JSON. L toggles the trail and F changes camera.

## Agent experiments

Run these examples in a POSIX shell. The same JSON objects work through MCP and the SDK.

```sh
npm run -s x drone_validate '{"provenance":"synthetic","inputs":[{"ticks":120}],"reference":[{"time":0,"position":[0,0,2]},{"time":1,"position":[0,0,2]}],"thresholds":{"positionM":{"rmse":0.01}}}'
npm run -s x drone_fleet '{"vehicles":[{"id":"A","start":[-1,0,2],"inputs":[{"ticks":120,"right":1}]},{"id":"B","start":[1,0,2],"inputs":[{"ticks":120,"right":-1}]}]}'
npm run -s x package_motion_lab '{"grid":28,"wind":4,"particles":16384}'
```

- Validation interpolates to strictly increasing reference times in seconds. Optional channels are velocity, orientation under `attitude` and `remainingWh`. Provide each channel throughout or omit it. Declare measured or synthetic provenance yourself. The tool cannot authenticate logs. A synthetic pass checks regression only.
- Fleet runs 2–16 equal-mass WASM sessions in input order. A vehicle holds neutral controls after its last segment. Pair contacts use discrete 0.25 m spheres with four separation passes per tick. Counts are separate from ground and obstacle contacts. Sensor updates reflect pair corrections on subsequent samples. Close clusters or fast crossings may produce residual overlap or missed contacts.
- SDK `createHoverEpisode(wasmBytes, parsedConfig, seconds)` returns reset and step functions. Call reset for the initial observation and step with four normalized controls at 10 Hz. Observations contain relative GPS, acceleration, gyro and remaining energy fraction. Reward averages 1/(1 + distance squared) from the start. Contact, battery depletion or moving beyond 10 m ends the episode with −1. The time limit sets truncated. Reset before continuing. No policy is supplied.
- Open `../Motion Lab.html` for the pinned cloth, shallow water and WebGL 2 wind particle experiments. The first two loop samples from the Rust WASM core. Particle advection runs through transform feedback. These independent demonstrations do not feed forces into flight.

Run `npm run core:test` for Rust, replay and browser checks. Use `TEST_CORE=1 npm run verify` in a POSIX shell with the full studio dependencies for integration coverage.
