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

The air model uses linear drag and smooth gusts. There is no propeller wake or fluid solver. A frictionless, non-bouncing sphere of radius 0.25 m contacts the ground and configured boxes. Trees, scenery and landing markings are decorative. Local GPS-like positions and inertial readings have bounded synthetic noise. The controller reads simulated body state directly. The battery and motor models have no calibration against hardware.

Use `npm run core:test` for Rust, replay and browser checks. After building the core and installing the other studio test dependencies, run `TEST_CORE=1 npm run verify` for full integration coverage.
