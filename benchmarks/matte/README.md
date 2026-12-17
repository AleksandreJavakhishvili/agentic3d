# Matte noise and detail

At 32 samples, the revised Rust studio filter checks surface orientation more strictly on the second pass, then recombines adjacent matte pixels with nearly matching normals. The first pass still gathers noise across gentle curves. The previous build is 2c4c099. This changes PNG pixels for opt-in studio renders above 16 samples.

| CPU pair | Previous studio | Revised studio |
|---|---|---|
| Character 0 | ![](hop-cpu-previous-0.png) | ![](hop-cpu-studio-0.png) |
| Character 89 | ![](hop-cpu-previous-89.png) | ![](hop-cpu-studio-89.png) |
| Lamp 0 | ![](lamp-cpu-previous-0.png) | ![](lamp-cpu-studio-0.png) |
| Lamp 89 | ![](lamp-cpu-previous-89.png) | ![](lamp-cpu-studio-89.png) |

Two fresh agent reviewers received unlabeled CPU pairs, reversing order between reviewers and between seeds. Both preferred the revised character overall at both seeds, yet both preferred the previous character's detail. Both found less grain in all four revised images. One tied the lamp pairs overall and the other preferred both revised lamps. These are repeated judgments on two scenes, with no human panel or Cycles comparison.

## Measurements

[Raw scores](results.json) use the [reflection benchmark](../gloss/README.md) masks and sampling. The two additional scenes are 320 px square. The table gives ranges of percentage reductions in RGB RMSE across CPU and Metal. Reference error compares each seed with an independent 512-sample CPU image. Seed difference compares the two 32-sample images directly under the same reference masks. Smoothing alone can reduce this second metric while losing detail.

| Scene | Reference error reduction | Seed difference reduction |
|---|---:|---:|
| Bird 1 | 1.77–1.88% | 2.43–2.51% |
| Bird 2 | 2.25–2.37% | 3.90–3.93% |
| Speaker | 1.37–1.51% | 2.06–2.11% |
| Pendant | up to 0.01% worse | 0.04% |
| Character | 7.76–7.80% | 14.29–14.34% |
| Lamp | 2.26–2.32% | 4.17–4.30% |

On the birds, teal seed difference fell 2.17–2.71% and teal reference error fell 0.22–0.82%. Bright error rose by up to 0.42%. Lamp edge error rose by up to 0.05%. The changes are small and the reference has residual noise.

The first candidate tightened both passes. Teal seed difference rose 4.52% and 3.19% on the CPU birds, despite better reference scores. Its two blind reviewers split on the character and lamp at seed 0. Those additional scenes were outside the original tuning set but were seen before the final iteration. The final change restricts tighter filtering to the wider pass. No speed claim was tested.

## Reproduce

From the repository root after installing npm dependencies, use separate release binaries and a fresh .local/matte directory. On non-Metal hosts omit the metal feature and run only cpu.

```sh
export COMPARE_STUDIO=1
previous=$(mktemp -d)
git worktree add --detach "$previous" 2c4c099
for root in "$previous" "$PWD"; do
  (cd "$root/native-agent" && cargo build --locked --release --features web-export,metal)
done
node benchmarks/gloss/render.mjs reference
for backend in cpu metal; do
  BACKEND=$backend AGENTIC3D_CANDIDATE="$previous/native-agent/target/release/agentic3d" node benchmarks/gloss/render.mjs previous
  BACKEND=$backend node benchmarks/gloss/render.mjs studio
done
node benchmarks/gloss/score.mjs > .local/matte/results.json
git worktree remove "$previous"
```
