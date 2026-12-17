# Agentic3D objective

Fully implement Agentic3D as a working general-purpose agent-native 3D creation and game development platform in studio/, continuing beyond the jewelry POC. Own the portable scene format, engine interfaces, CLI/MCP/SDK and versioned history. Enable external agents to author and observe models, assets, materials, lighting, optimized high-quality renders, physics, animation, interactive scenes and packaged standalone games, with lightweight human review. Follow the user's vision and evolving instructions and docs/PLAN.md, including replaceable rendering and simulation backends and an independent game runtime. Implement, integrate, test and document each milestone, maintain reproducible working examples including jewelry, avoid duplicate code and speculative abstractions. Do not treat a milestone, demo, or plan as completion.

## Current priority

Help external agents deliver editable, high-quality 3D projects and playable standalone games with fewer tokens, less time and fewer mistakes. Use this order to choose engineering work from the broader plan.

1. **Agent-native authoring.** Reduce tool discovery, repeated calls, redundant output and manual repair. Let agents inspect, revise, validate and undo changes through the CLI, MCP and SDK.
2. **Visual quality.** Improve reusable geometry, character construction, animation, materials, lighting and rendering. Test on unseen briefs to catch fixes that only work for one example.
3. **Rust migration.** Move heavy computation and runtime orchestration into shared Rust code for desktop and WebAssembly. Measure startup, memory and throughput. Verify portable projects and replay compatibility.
4. **Reusable simulation.** Prefer proven libraries behind interchangeable interfaces. Invest in custom solvers when a reproducible workload shows a gap in accuracy, stability, repeatability or cost. Keep game rules and asset choices in projects.
5. **End-to-end comparisons.** Establish baselines before implementation and repeat after each material change. Compare with Blender for shared creation tasks and a suitable game engine for playable builds. Keep Blender outside the runtime.

## First investment test

Start with a matched authoring benchmark. Use the existing character, jewelry and playable game examples as starting points for new briefs. Include one unannounced revision per brief. Require editable sources, a verified export and a reproducible render or winning replay. Run fresh agents with the same model, reasoning setting, time allowance, brief and review opportunities.

Record elapsed time, tool calls, retries, input, cached input, output, reasoning tokens when available, failures and human interventions. Keep billed cost separate from token counts. Use blind reviewers for visual quality, automated checks for correctness and explicit pass criteria for each brief. Retain failed runs.

## Acceptance criteria

- A fresh agent can complete each workflow through revision and delivery without manual repair. The delivered projects reopen, support undo and reproduce their checked results.
- Across repeated matched runs, median time and total tokens per successful delivery improve against the prior Agentic3D baseline, including the cost of failed attempts. Correctness, completion rate and blind visual quality hold or improve. Report results separately by workflow.
- Publish reproducible comparisons with competing tools, including regressions, limitations and any differences in starting assets. Claim an advantage only on workloads where the evidence supports it.
- Verify the broader platform requirements above and the relevant checks in [PLAN.md](PLAN.md). Passing the first investment test alone does not establish platform completion.

## Working constraints

Use Agentic3D's own rendering engines. Keep external agents in control. Use the desktop and browser for lightweight review. Include CAD exchange. Measure speed and visual quality separately with reproducible workloads. Record evidence in [STATUS.md](STATUS.md) and track the implementation in [PLAN.md](PLAN.md).
