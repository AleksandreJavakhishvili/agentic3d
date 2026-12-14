# Physics verification

Run these from the studio directory after installing Node dependencies. The first command uses uv to isolate the pinned Z3 package. Shipping games have no Python or Z3 dependency.

```sh
uv run verification/contact.py
node --import tsx --test tests/impulse-verification.test.ts tests/strands.test.ts
```

## What the results mean

[The checker](contact.py) expresses each claim over exact real numbers. It requires satisfiable assumptions, then searches for a counterexample to the claim. Only an unsatisfiable counterexample query passes a proof obligation. An inconclusive answer or timeout fails. A deliberately halved correction must produce a counterexample. This trusts Z3 and the translation into equations. It provides no separately checkable Lean certificate or proof of the TypeScript program.

For [strand contact](../src/physics/strand-contact.ts), the checks cover positive effective inverse mass, closure along a frozen unit normal at fixed interpolation weights, preservation of the position difference used to infer velocity, the constrained quadratic minimum on a single edge and bounds on each coordinate of a tapered link. A later constraint may move the contact again.

For a [central rigid impact](../src/physics/impulse.ts), two finite positive masses approach along one normal without friction or spin coupling. The effective restitution is between zero and one, including zero for a resting contact. Checks cover momentum, separating speed, the kinetic energy identity, nonnegative impulse and nonpositive energy change. External work, multiple simultaneous contacts, rotation and friction need separate claims.

## Connecting equations to the engine

- For each of 128 seeded or boundary pairs, [Node](pairs.mjs) runs one production contact pass. Z3 independently asks whether any two points on the tapered links overlap beyond the squared-gap tolerance, using bounded real parameters. The oracle shares no sorting, boundary search or stationary point logic with the engine. Inputs use binary fractions. The zero-width outer endpoints and the tolerance are shared modeling assumptions.
- [Rigid impact tests](../tests/impulse-verification.test.ts) run 768 mass, speed and restitution combinations through the native constraint. They also exercise the resting threshold, separating bodies and an additional iteration.
- [Strand tests](../tests/strands.test.ts) check crossing, parallel overlap, root anchoring and link lengths after integration. The three existing scene hashes check the default path separately.

A passing run gives mathematical guarantees under the listed assumptions and finite evidence about floating-point behavior. It cannot establish physical accuracy against real materials. For that, record measured trajectories and compare errors while varying the step size, contact density and material parameters.
