# Exploratium objective

Fully implement Exploratium as a working general-purpose agent-native 3D creation and game development platform in studio/, continuing beyond the jewelry POC. Own the portable scene format, engine interfaces, CLI/MCP/SDK and versioned history. Enable external agents to author and observe models, assets, materials, lighting, optimized high-quality renders, physics, animation, interactive scenes and packaged standalone games, with lightweight human review. Follow the user's vision and evolving instructions and docs/PLAN.md, including replaceable rendering and simulation backends and an independent game runtime. Implement, integrate, test and document each milestone, maintain reproducible working examples including jewelry, avoid duplicate code and speculative abstractions. Do not treat a milestone, demo, or plan as completion.

## Follow-up requested by the user

After the platform goal passes its acceptance checks, prioritize improving physics. Compare accuracy, stability, repeatability and cost against the current Rapier backend. Retain interchangeable solvers and portable scene data.

## Working constraints

Use Exploratium's own rendering engines. Keep external agents in control. Use the desktop and browser for lightweight review. Include CAD exchange. Measure speed and visual quality separately with reproducible workloads. Record evidence in [STATUS.md](STATUS.md) and track the implementation in [PLAN.md](PLAN.md).
