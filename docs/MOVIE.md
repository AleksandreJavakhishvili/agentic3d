# MP4 export

`makeMovie(scene, revision, options)` renders a [keyframed scene](ANIMATION.md) or a [physics scene](PHYSICS.md), including scenes that combine both with the studio tracer. Install ffmpeg with the libx264 encoder on PATH. Blender is unnecessary.

For a quick preview of [the copper vane](../examples/animation.json), pass its parsed scene and source revision.

```ts
const { path, fps, frames } = await makeMovie(scene, revision, {
  width: 320,
  height: 180,
  samples: 2,
  fps: 12,
  duration: 2,
})
```

This produces 24 frames of silent H.264 video in an MP4 container with 4:2:0 chroma. Each call creates a unique `exports/r<revision>-<uuid>.mp4` under `AGENTIC3D_HOME` (default `studio/.local`). Display-mapped RGBA pixels stream directly to ffmpeg. No frames enter the render gallery, and failed exports remove their partial file.

## Options

The command layer can spread `movieShape` into a Zod object alongside its own revision field. All movie options are optional.

| Option        | Default                                  | Accepted values                       |
| ------------- | ---------------------------------------- | ------------------------------------- |
| width, height | 640, 360                                 | Even integers from 64 to 4096 pixels  |
| samples       | 4                                        | 1–512 samples per pixel               |
| backend       | auto                                     | `auto`, `cpu`, `metal`                |
| fps           | 24                                       | Integer from 1 to 60                  |
| duration      | Animation length or 1 second for physics | Greater than 0 and at most 60 seconds |

The exporter allows up to 600 frames and 1 billion pixel samples per clip (`width × height × samples × frames`). Shorten the clip or lower the frame rate to reduce frame count. Lowering resolution or samples also reduces the rendering cost.

## Timing

Frame zero shows the initial pose. The exporter samples at `i / fps` seconds for every frame before the requested end time. A fractional frame rounds up, so the output runs for `frames / fps` seconds. The exact end pose is excluded to avoid duplicating the first frame of a loop.

- Keyframes follow the scene's loop or clamp setting when duration exceeds the animation length.
- Physics runs once from step zero with the scene's fixed timestep. Each frame uses the nearest solver step.

- Key camera, light, exposure and decorative part motion alongside either solver. Body transforms come from the solver. Use a [kinematic body](PHYSICS.md#moving-platforms) to animate a collider. Tracks aimed at a fixed or dynamic body or its ancestors are rejected. An unbound child follows its nearest simulated ancestor and can have local keys. Static scenes still require a motion source.
- The SDK exports `motionFrames(scene, times)`. Iterate with `for await` over the result to access sampled frames at nondecreasing seconds from 0 through 60. The stream keeps one solver alive and releases it on completion, error or early exit. Read world poses from `frame.model.objects`. The scene retains authored physics data. Treat shared mesh data as immutable.

Run `node --import tsx --test tests/movie.test.ts` from `studio` to exercise the CPU tracer, ffmpeg and ffprobe in a temporary export directory.

## Sandbox recordings

Pass `replay: {inputs}` with the same control runs used by `play`. The [Moon Orchard example](SANDBOX.md#capture-an-input-replay) includes a complete recording. One session advances through every input tick, even when the output frame rate skips over an event. Physics, actions, visibility and attached objects follow the game runtime. The studio tracer samples camera, light and exposure tracks at the actual simulation tick. See [Orbit Arcade](SANDBOX.md#animated-gameplay-and-lighting) for an example with moving panels.

By default playback includes the spawn frame and a final sample at the first frame boundary at or after the last tick. A 650-tick recording at 120 Hz produces 131 frames at 24 fps. An explicit duration uses the ordinary half-open movie interval. Extending past a win, loss or the end of the input holds the final state. Existing frame and sample limits still apply.
