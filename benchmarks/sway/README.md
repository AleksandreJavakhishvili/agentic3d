# Sway · matched animation task

![First squat at half a second, Agentic3D left and Blender right](preview.png)

Two independent agents received the [same brief](brief.txt), the same unrigged assembly and short tool-specific launch instructions. One used the Agentic3D SDK at 589fb82 with the native project. The other used Blender 4.5.3 with the corresponding static GLB. Both ran on the same machine with overlapping task windows. Each delivered an editable project, generator and animated GLB. The shared player uses Three.js with identical camera and lights. This comparison measures animation authoring and interchange. It does not compare render engines, model creation, or physical stability.

## First deliveries

| Metric | Agentic3D | Blender |
|---|---:|---:|
| Agent seconds | 68.463 | 61.083 |
| Tool calls | 7 | 5 |
| Uncached input | 18,807 | 16,217 |
| Cached input | 102,167 | 67,924 |
| Output | 2,295 | 2,141 |
| Total tokens | 123,269 | 86,282 |
| Illustrative weighted units | 0.04050 | 0.03371 |
| Largest leg endpoint error, mm | 0.060665 | 0.060007 |
| Largest face attachment error, mm | 0.022956 | 0.000019 |
| Foot drift and loop closure error, mm | 0 | 0 |
| GLB bytes | 99,336 | 240,116 |

Both met the 0.5 mm endpoint limit at all 481 playback times. Blender took 7.38 fewer seconds and used 36,987 fewer tokens. This single pair cannot establish an average difference or a perceptual winner. The [usage counters](usage.json) cover one complete task each including the artists' own checks. They exclude fixture preparation, independent scoring, video production and subsequent engineering. The illustrative rates are 1, 0.1 and 5 units per million uncached input, cached input and output tokens. They are not billed prices. Both artists solved the link geometry procedurally. The Agentic3D artist wrote a custom GLB verification loop. A reusable check for exported joints could reduce that work.

[Scores](scores.json) include file digests and validation warnings. [Scoring](score.mjs) uses a separate GLTFLoader and AnimationMixer, samples 0 through 2 seconds at 240 Hz and checks for one clip with 49 keys per track. It compares rigid cylinder cap centers against joint centers, world positions of all foot vertices against time zero, all vertex positions across the loop seam, and head turns using the eye line. Face error measures the difference between each face part center and its expected position rotating rigidly around the head. The checks assume rigid meshes with centered, axis-aligned local geometry. No continuous-time guarantee or human quality rating is implied.

## Export improvement after the trial

Agentic3D baked a separate world-space track for every attachment. Linear position interpolation cuts across a rotating parent's arc. The current exporter adds scale-free parent pivots to animated rigid assemblies. The [same project](agentic3d/result.json) now exports [12 tracks instead of 30](current.json), weighs 83,912 bytes and has less than 0.000001 mm measured face error. Link error is unchanged. The improvement is below a pixel in the paired video. Neither the original files nor the recorded agent costs include this change.

## Reproduce

From studio with dependencies installed and the rigid build available, use the following commands. Video generation also uses Chrome and ffmpeg.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
node --import tsx benchmarks/sway/prepare.ts
node benchmarks/sway/score.mjs
node --import tsx benchmarks/sway/reexport.mjs
node benchmarks/sway/view.mjs /tmp/sway.mp4
```

The original artist scripts are archived for review. Run them in copies of the respective folders to preserve the measured files. The [Agentic3D script](agentic3d/generate.mjs) uses the original flat-node layout for its own checks and should run with commit 589fb82 from the artist folder using `node --import tsx generate.mjs`. Use the re-export command above for current builds. The [Blender script](blender/sway.py) runs with `blender -b --factory-startup -P sway.py` and regenerates the editable blend file locally. Blender is only needed to rerun that artist's script. Timing and token totals require new agent tasks to repeat.

The [matched revision](revision/README.md) measures how two fresh agents changed squat depth and verified the delivered animation.

## Repeated Agentic3D revisions

Four fresh agents used the same model, [starting project](agentic3d/result.json) and [revision brief](revision/brief.txt). A wrote custom leg calculations. B received a usage example for the new `animateChains` helper. The agents chose their own internal checks. Both approaches ran on a shared machine with overlapping tasks.

| Run | Approach | Total tokens | Agent seconds | Worst link error (mm) |
|---|---|---:|---:|---:|
| A1 | Custom | 165,659 | 72.548 | 0.07932 |
| B1 | Helper | 105,937 | 42.216 | 0.07775 |
| A2 | Custom | 135,729 | 63.759 | 0.07775 |
| B2 | Helper | 125,174 | 53.830 | 0.07775 |

Three.js playback at 481 instants per exported GLB found zero plant drift and loop error in all four clips. The helper took 96.046 summed agent seconds versus 136.307 and 231,111 total tokens versus 301,388 including cached input. Uncached input fell 17.7% and output fell 26.2%. These figures include the effect of the usage hint. Two pairs on one robot give limited evidence about other tasks or tools. Time excludes development, launching agents and independent scoring. The [aggregate counters](trials.json) include illustrative cost scenarios with rates of 1, 0.1 and 5 per million uncached input, cached input and output tokens respectively.

![First pair at the same playback time](trial.png)

From the studio root, recheck the archived GLB hashes and playback and render the first pair with Chrome and ffmpeg.

```sh
node benchmarks/sway/trials.mjs
node benchmarks/sway/view.mjs --trial /tmp/trial.mp4
```

To regenerate in a disposable checkout after building, run the commands below. The scripts replace measured files. Timing and usage require fresh agents. To collect their counters pass four session log paths to `trials.mjs` in A1, B1, A2, B2 order. Keep session logs private.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
cd benchmarks/sway
for run in a1 b1 a2 b2; do cp agentic3d/result.json "$run/start.json"; done
(cd a1 && node --import tsx scripts/generate.mts)
(cd b1 && node --import tsx generate.mjs)
(cd a2 && node --import tsx scripts/generate.mjs)
(cd b2 && node --import tsx generate.mjs)
```

## Four steps

[Play the GLB](walk.glb) or generate a two-view video. The [script](walk.mjs) reuses the original robot and authors a two-second forward walk with alternating support, counter-swinging arms and a head tilt. The chain solver generates the leg motion at 48 fps. The Rust audit checks six stance intervals, floor penetration for each sole, four link alignments and two final destinations. Three.js independently samples 481 poses, checking floor clearance, 16 mm peak lift and 160 mm forward travel. This is a kinematic example. It does not simulate weight transfer or prove balance.

![Robot walking from two angles](walk.png)

```sh
node --import tsx benchmarks/sway/walk.mjs
node benchmarks/sway/view.mjs --walk /tmp/walk.mp4
```

## Balance during steps

The [walk script](walk.mjs) fits the same four steps on two sets of leg proportions. The taller variant raises the bind hips and root controls by 30 mm. Both use a six-point upper-body model totaling 3.6 kg, gravity of 9810 mm/s², static friction coefficient 0.6, at least one grounded sole and 2 mm minimum support margin. Each cell below counts failed checks out of 479 interior samples at 240 Hz.

| Thigh + shin | Original easing | Cubic path | After fitting | Lowest margin on separate 239 Hz grid |
|---|---:|---:|---:|---:|
| [60 + 60 mm](balanced.glb) | 139 | 78 | 0 | 2.067 mm |
| [70 + 80 mm](tall.glb) | 169 | 68 | 0 | 2.069 mm |

The maximum XY control adjustments were 11.96 and 10.41 mm. Both motions also passed all 95 interior checks at 48 Hz. The largest measured joint error in either GLB was 0.123 mm rounded up. Support estimates apply to authored poses and omit leg masses, spin inertia and actuator limits. The GLBs are checked for geometry and contacts. These measurements cannot establish continuous stability.

![Two leg proportions at the same point in the walk](balance.png)

```sh
node --import tsx benchmarks/sway/walk.mjs --balanced
node --import tsx benchmarks/sway/walk.mjs --tall
node benchmarks/sway/view.mjs --balance /tmp/balance.mp4
```

## Support in the delivered GLB

The authored estimates above missed a delivery problem. The original 48 fps files passed the 3.6 kg estimate when observed at 48 Hz. Sampling the linear GLB segments at 240 Hz produced 134 and 154 failures. The [expanded model](loads.mjs) adds 0.30 kg per leg, split between thigh, knee, shin, boot and sole. These illustrative masses bring the total to 4.2 kg.

The revision uses a 6 mm planning margin on the upper-body path and 240 fps baking. The acceptance threshold stays at 2 mm for both versions. Results below use all 16 point masses at 240 Hz, with 479 interior samples per clip.

| Rig | Original failures | Revised failures | Original minimum | Revised minimum |
|---|---:|---:|---:|---:|
| [60 + 60 mm](dense.glb) | 161 | 0 | −51.63 mm | 3.04 mm |
| [70 + 80 mm](dense-tall.glb) | 180 | 0 | −59.50 mm | 2.98 mm |

Both revisions passed at 48, 60, 96, 120, 144, 180, 200, 239, 240, 241, 270 and 299 Hz with both mass models. Each GLB grew from about 99 kB to 185 kB. These are sampled point-mass estimates. The two design changes were tested together and the measurements do not establish continuous stability.

![The standard rig before and after fitting and denser baking. Red bars fall below the 2 mm threshold.](support.png)

```sh
node --import tsx benchmarks/sway/walk.mjs --dense
node --import tsx benchmarks/sway/walk.mjs --dense --tall
node --import tsx benchmarks/sway/mass.mjs
node --import tsx benchmarks/sway/view.mjs --support /tmp/support.mp4
```

## Export size and rotational inertia

The optimizer checked 16 candidate bake rates from 48 to 240 fps, using the same two-second paths as the dense files. The geometry checks cover both legs, six planted intervals, the floor and the final destinations. All 12 observation rates above must also pass the 4.2 kg support model including spin torque. The [load definitions](loads.mjs) approximate each mass as a uniform solid ellipsoid or elliptical cylinder using the part dimensions.

| Selected file | Bytes at 240 fps | Bytes at 220 fps | Minimum margin with spin | Without spin |
|---|---:|---:|---:|---:|
| [Standard](optimized.glb) | 185,120 | 176,160 | 2.398 mm | 2.269 mm |
| [Tall](optimized-tall.glb) | 185,116 | 176,156 | 2.264 mm | 2.134 mm |

220 fps was the smallest passing candidate for both rigs. At 216 fps both failed a support check. The highest observation rate (299 Hz) gave the lowest margin on each selected clip. The direction of the effect of spin depends on the motion. The results cover these tested grids and illustrative inertias only.

```sh
node --import tsx benchmarks/sway/walk.mjs --optimize
node --import tsx benchmarks/sway/walk.mjs --optimize --tall
node --import tsx benchmarks/sway/mass.mjs
```

The walk script checks the selected file against the search digest and runs independent vertex checks in Three.js. The mass script replays the archived deliveries without refitting.

### Trajectory fidelity

The same `--optimize` commands compare all rigid parts against the source at 480 Hz and authored key times with a 0.1 mm maximum vertex error. Both rigs retained the 220 fps selection. In both cases the worst error was on the right shin.

| Rig | 48 fps candidate | 220 fps selection |
|---|---:|---:|
| Standard | 0.879 mm | 0.070 mm |
| Tall | 0.758 mm | 0.063 mm |

The 48 fps candidates passed the link, contact and final waypoint rules. They failed both the trajectory and multi-rate support checks. The [isolated gesture test](../../tests/trajectory.test.ts) shows how trajectory checking changes the selection even without a support model.
