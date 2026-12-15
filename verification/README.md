# Physics verification

Run these from the studio directory after installing Node dependencies. The first command uses uv to isolate the pinned Z3 package. Shipping games have no Python or Z3 dependency.

```sh
uv run verification/contact.py
node --import tsx --test tests/sphere-crossing.test.ts tests/mesh-crossing.test.ts tests/impulse-verification.test.ts tests/native-physics.test.ts tests/violation.test.ts tests/strands.test.ts tests/strand-reaction.test.ts tests/strand-load.test.ts
```

## What the results mean

[The checker](contact.py) expresses each claim over exact real numbers. It requires satisfiable assumptions, then searches for a counterexample to the claim. Only an unsatisfiable counterexample query passes a proof obligation. An inconclusive answer or timeout fails. A deliberately halved correction must produce a counterexample. This trusts Z3 and the translation into equations. It provides no separately checkable Lean certificate or proof of the TypeScript program.

For [strand contact](../src/physics/strand-contact.ts), the checks cover positive effective inverse mass, closure along a frozen unit normal at fixed interpolation weights, preservation of the position difference used to infer velocity, the constrained quadratic minimum on a single edge and bounds on each coordinate of a tapered link. A later constraint may move the contact again.

For a [central rigid impact](../src/physics/impulse.ts), two finite positive masses approach along one normal without friction or spin coupling. The effective restitution is between zero and one, including zero for a resting contact. Checks cover momentum, separating speed, the kinetic energy identity, nonnegative impulse and nonpositive energy change. External work, multiple simultaneous contacts, rotation and friction need separate claims.

## Linked body impacts

Run `TEST_LEAN=1 node --import tsx --test tests/joint-impact.test.ts` after installing Lean. Omit the environment variable to run just the numerical tests. The [648-case sweep](../tests/joint-impact.test.ts) varies the link mass, incoming sphere mass, coefficient of restitution, friction and transverse speed. It compares the two in-plane velocity components and angular speed about Z for each sphere. The middle sphere has mass from 1e-7 to 100 with unit-mass neighbors. Lean checks the recorded balances for 18 of these impacts, covering both 1e-7 and 0.001 link masses at all three friction and restitution settings with unit incoming mass and −30 mm/s transverse speed.

The [reference](joint-impact.ts) replaces the three fixed spheres with a single rigid body of the same mass, center of mass and rotational inertia. The normal impulse follows from conservation of momentum and the prescribed restitution. For tangential motion, each body's contact response is its inverse mass plus the squared lever arm divided by inertia. Divide the incoming tangential speed by the combined response and clip the impulse to the Coulomb friction bound. The resulting translation and rotation give each sphere's velocity. This calculation assumes a single point impact and an initially stationary straight assembly.

The long-chain test extends the stationary assembly with 9, 10, 32 or 128 unit-mass spheres at 3 mm intervals to the left. For each length it recomputes the center and inertia at link masses of 0.001, 1e-6 and 1e-7. Before incremental velocity updates, the 10-sphere extension at 1e-6 link mass and friction 0.5 missed the rebound by 101.53 mm/s even with enough matrix storage. With a transverse speed of −30 mm/s and friction 0.5, the old dense fallback missed the rebound by 94.23 mm/s at 75 axes. The test requires velocity and spin errors below 1e-8 in mm/s and rad/s, respectively, with no budget or iteration limit hits. It also checks sliding at friction 0.01 and bounds matrix storage at 60 entries per axis for this geometry. These are numerical checks. The storage bound depends on the connection pattern.

The same test connects 13, 32 or 128 additional spheres directly to the middle or struck sphere. The mass distribution stays unchanged, so the same analytic result applies. These 54 branched cases cover zero friction, sliding and sticking. A separate pulse test removes the incoming sphere and checks all 35 bodies against the applied force integrated over one tick divided by their combined mass. Lean checks one recorded balance for each attachment choice with 13 extra bodies. On the middle attachment at link mass 0.001 and friction 0.5, the former fallback gave 7.378 mm/s after 128 passes. The coupled solver gives 105.001 mm/s after 17 passes, matching the reference to the precision shown.

To reproduce the 15-joint case through the agent commands, run from the repository root.

```sh
export AGENTIC3D_HOME="$(mktemp -d)"
node --import tsx --input-type=module -e "import {jointImpact, extendAssembly} from './examples/joint-stress.ts'; const scene=jointImpact({friction:0.5,sideSpeed:-30}); extendAssembly(scene,13,'middle'); console.log(JSON.stringify(scene))" > "$AGENTIC3D_HOME/hub.json"
npm run -s open -- "$AGENTIC3D_HOME/hub.json" >/dev/null
npm run -s x simulate '{"steps":1,"stride":1,"observe":["ball","middle","extra12"],"stop":{"kind":"solver","metric":"frictionBudgetHits","atLeast":1},"profile":true}'
npm run -s x trace_game '{"inputs":[{"x":0,"y":0,"ticks":1}],"stride":1,"observe":["ball","middle","extra12"],"stop":{"kind":"solver","metric":"frictionBudgetHits","atLeast":1}}'
```

For the multi-body test, replace `extendAssembly(scene,13,'middle')` above with `extendAssembly(scene,80,['middle','left','right','extra0'])`. The function assigns successive branches to the listed bodies in order, cycling through the list. The first extra sphere becomes a fourth attachment point. The expected X rebound is 117.108469 mm/s and both commands should report zero friction budget hits.

The [impact tests](../tests/joint-impact.test.ts) include 54 cases with two or three attachment points and 18 with four. They check every body's velocity and spin against the same single rigid body calculation. Before support for multiple shared bodies, 48 of the first 54 cases exceeded the 1e-8 motion tolerance. A separate grid test places 80 branches off the impact axis and checks linear momentum, angular momentum about the origin and rigid motion relative to the struck sphere. Lean checks recorded balances from one selected straight impact per attachment pattern. These checks do not prove the numerical solver for arbitrary graphs.

The [band solver](../src/physics/band.ts) separates local impulses x, shared velocity increments z and direct impulses d. Each shared body contributes three linear and three angular components to z. The local equations are `A x + U z = r`. Eliminate A against r and the columns of U to obtain y and W, so `x = y − Wz`. The impulse response matrices V and Vd map local and direct impulses into shared motion. Substitution gives `(I + VᵀW) z − Vdᵀ d = Vᵀ y`. Direct joint and contact equations supply the remaining rows `Ud z + D d = rd`. Scaling these rows before pivoting helps when endpoint masses differ greatly. The solve requires invertible local and reduced systems. The [matrix tests](../tests/impulse-verification.test.ts) exercise row exchanges, singular reduction, rotated inertia, reversed endpoints, 32 contacts sharing one body and a contact connecting two groups during sticking and sliding.

The tests also collide two equal-mass chains and exercise a drive transverse to the impact. Selected Lean checks verify recorded joint balances including contact impulses. The independent calculation checks whether the resulting motion matches this collision model.

## Linked slider travel

Run `node --import tsx verification/joint-travel.ts` to sweep 900 [joint stress](../examples/joint-stress.ts) cases with five link masses, three effort caps, five motor targets, three force pulses and four drive settings. Each case runs twice, once with a single fixed mount and once with an additional reversed mount joining the same bodies. The two implicit settings differ in their travel predictor. The exponential and sustained settings share the same drive law here because the fixture excludes external contacts.

The two bodies joined by the fixed mount can be treated as a single payload along X. For each captured solve, the [reference](joint-travel.ts) uses their combined momentum to find the incoming payload speed relative to the carriage. If this speed is u, the inverse mass sum of the carriage and payload is R, and g is damping times the interval divided by the inverse mass sum of the two motor endpoints, the unconstrained implicit drive impulse is g(target − u)/(1 + gR). Clip that impulse to the effort budget, compute the resulting speed, then clamp speed to the available travel. Recompute drive from the clamped speed. The rest of the required impulse comes from the stop.

For integrated drives the reference uses bisection over the reachable endpoint speeds. At each candidate speed it integrates the motor equation backward with fourth-order Runge–Kutta and adaptive step doubling. Subtracting the external kick gives the drive contribution, which must agree with the payload momentum change. This reference uses the known pulse and checks the recorded acceleration. It does not call the production phase solver. An engaged stop uses the same implicit split as above.

The sweep checks each recorded speed, drive and stop impulse. It compares all three bodies’ axial positions and speeds across the paired runs after every tick. Redundant mount impulses can have several valid distributions, so the comparison uses motion. At tick boundaries it also checks travel and total momentum against the known external pulse. It fails if any absolute error reaches 1e-7 in the corresponding units of mm, mm/s or kg mm/s. The reference uses observed incoming velocities and mount positions, so it checks the local response. The [regression tests](../tests/joint-residual.test.ts) separately check end positions, release and selected Lean replay results.

## First obstacle in a sweep

Run `uv run verification/contact.py` from the studio directory. The [cast order fixture](cast-order.mjs) passes each query through the live world API with verification enabled. The reference solves squared distance to each closed box using exact real arithmetic on the decimal inputs. A capsule's segment is parallel to the unused box axis and completely within its slab, so its minimum distance equals that of its center in these fixtures.

The 144 checks vary travel axis, direction, probe type, offset from the grazing edge and which obstacle leads. For each of the 96 unique first contacts, neither collider can be reached through the lower bound and only the selected collider can be reached through the upper bound. For the 48 coincident pairs, both must be reachable through the upper bound and the engine must report ambiguity. The checker rejects unknown solver results. These cases test the returned intervals and ordering for the stated geometry. They do not prove the floating-point implementation correct for all scenes.

## Static contact at a boundary

Run `TEST_LEAN=1 node --import tsx --test tests/shape-casts.test.ts` from the studio directory. The [shape tests](../tests/shape-casts.test.ts) compare the solver’s signed residual against six Lean computations at a box face and a rounded edge. Each triple includes contact and a shift of one binary64 spacing in either direction. A separate test offsets two spheres by 2⁻³⁰ mm perpendicular to a 5 mm center distance. The computed floating-point length remains 5 mm, while the exact squared residual is positive at 2⁻⁶⁰ mm².

[BoxGap.interval](lean/BoxGap.lean) proves that two closed rational intervals have a common point exactly when their signed gap is nonpositive. Applying it to all three axes covers unrotated boxes. For a sphere the core is a point. For a rounded box it is the box before adding the margin. On each axis, `attained` constructs a pair of closest coordinates and `lower` bounds the squared distance for every other pair. `BoxGap.contact` combines the three results. With a combined radius r, a pair of core points at squared distance at most r² exists exactly when the sum of squared positive gaps minus r² is nonpositive.

The proof concerns rational coordinates and the distance formula. The [runtime predicate](../src/physics/exact-contact.ts) uses [binary64 decoding](../src/physics/dyadic.ts) shared with the certificate generators. The six comparisons test that implementation on selected inputs. They do not prove the decoder, shape fitting, witness rounding, detection between ticks or the numerical solver for rotated shapes.

## Sphere entry at floating-point boundaries

Run `uv run verification/contact.py`. The [Z3 checks](contact.py) prove the comparison used in the [sphere entry search](../src/physics/exact-contact.ts). For a convex quadratic with a positive value at zero and a positive first root, a nonnegative distance precedes that root exactly when the derivative is negative and the value is positive. This also covers a repeated root. Checking only the value could miss a transit that finishes before the query endpoint.

The [fixture](cast-order.mjs) exercises the live query on 60 sphere paths. The center offset perpendicular to a 5 mm radius sum varies from 2⁻²⁶ to 2⁻²⁰⁰ mm. Z3 receives exact rational representations of the binary inputs. For each reported entry it checks that contact is possible by that distance and impossible by its immediate binary64 predecessor. For each miss it checks the full inclusive segment. These tests concern the normalized path supplied to the sphere solver. They do not bound errors from fitting shapes or transforming velocities.

## Aligned box entry at floating-point boundaries

Run `uv run verification/contact.py`. The [production query](../src/physics/box-cast.ts) intersects the three closed intervals during which the boxes overlap on each world axis. A near tie, near-parallel grazing path or uncertain endpoint triggers a second calculation using exact integer ratios derived from the binary64 inputs. That calculation rounds the first contact distance up to a representable value. It keeps equality in the interval test, including when the path touches only a corner.

For verified misses, an independent check projects the segment onto the three face normals and the cross products of the travel direction with the three edges. A strictly positive minimum gap on one axis separates the full path. Dividing by the sum of the absolute axis components and rounding down to a power of two gives a conservative distance. The returned unit vector is approximate. If a positive bound cannot be represented, the check can remain unresolved.

The [132 Z3 cases](contact.py) vary axis order, signs, starting gaps, parallel passes, corner tangency and the inclusive range endpoint. Z3 searches for a shared point in both boxes at any allowed time. For a hit, it checks the returned distance and its immediate binary64 predecessor. The fixture uses the runtime’s normalized direction. These checks cover boxes with identity rotations and zero margin.

### Rotated box grazing boundaries

The [72 additional Z3 cases](contact.py) rotate the probe about each principal axis, reverse travel and move the path one binary64 step to either side of tangency. Z3 searches for bounded probe coordinates whose world point lies inside the target at some allowed time. This uses the same fitted basis as the runtime and tests membership independently of its projection and interval calculations. Each hit must be feasible by the reported distance and impossible at or before its predecessor. Each miss must be infeasible over the entire path. These fixtures cover fixed orientations and zero margin. They do not prove the numerical fast path or the construction of the basis from angles.

## Rounded box entry

Run `uv run verification/contact.py`. The [198 rounded boundary cases](contact.py) test an aligned box probe with a 3 mm margin, a sphere approaching a box and a box approaching a sphere. The fixture changes the travel axis, reflects the path and offsets a coordinate or range by one binary64 spacing. For a corner tangent, the offsets at closest approach are (2, −2, 1) mm up to rotation or reflection. Their length is 3 mm and the path is perpendicular to that vector. Z3 checks whether a point along the path reaches the rounded surface by the reported travel distance and whether it could do so one representable step earlier. A miss must stay clear over the full inclusive path.

The [rounded sweep](../src/physics/rounded-cast.ts) adds the two core half widths on each axis and the two rounding radii. A sphere has zero core width. Ordinary paths use the existing face, edge and corner calculation. For uncertain entries, the solver minimizes squared distance to the combined core using rational face-crossing times. Between crossings the derivative is affine. The first change from negative to nonnegative slope locates a minimum, including when an entire stretch of the path grazes a face. If the minimum admits contact, a binary search finds the first representable distance at or after entry.

The separation check uses the vector from the nearest point of the combined core to the relative center at minimum distance. The solver can bound the gap using integer arithmetic when the projected floating-point gap is too small. These tests cover fixed orientations. They do not verify every input or certify the full floating-point fast path.

## First contact between samples

Write relative displacement as p + vu + au² over normalized time 0 ≤ u ≤ 1. Here v is relative velocity times the interval length, a is half the relative acceleration times its squared length, and r is the sum of radii for a sphere pair. Two spheres touch or overlap when squared displacement is at most r².

- [Z3](contact.py) proves the linear closest-approach inequality. It also compares [production entries](crossings.mjs) against 832 exact feasibility queries with separated endpoints. These cover 160 sphere pairs, 160 sphere–box paths, 64 oriented box pairs, 64 tilted box–cylinder paths and 96 paths for each of four cylinder configurations. For a sphere and box, Z3 checks squared distance to the closed box. For two boxes, it asks whether a point can lie inside both at the same time. The point constraints use integer quaternion coefficients with the norm squared on the right. This check is independent of the production separating axes. For a miss, contact must be impossible throughout the interval. For a hit, contact must be impossible through the reported time minus 10⁻⁷ and possible by that time plus 10⁻⁷.
- For [cylinder crossings](../src/physics/cylinder-crossing.ts), Z3 checks exact radial and axial inequalities for parallel cylinders and for boxes aligned with the cylinder axis. For a sphere it subtracts the squared axial excess from the sphere radius squared. The remaining squared reach must be nonnegative and sufficient to cover the radial gap. The verifier handles the sign before squaring to eliminate square roots.
- For tilted boxes, Z3 eliminates the axial coordinate by combining each lower bound with each upper bound from the box faces and cylinder caps. The projected polygon intersects the disk if it exists and its closest point lies within the radius. The check considers bounding lines and pairs of lines whose outward normals support a nearest vertex. It uses integer quaternion coefficients and rational lengths.
- Run `node --import tsx verification/oblique.mjs` to check compatibility with discrete collision response. The seeded run generated 100,000 translated box paths with random rotations and accelerations against a unit cylinder. All 48,710 predicted entries produced a contact manifold. The same script checks 2,000 additional paths with both bodies rotating. It compares the arc search against 63 interior samples of the discrete box–box or box–cylinder contact solver. All 1,200 predicted entries produced a contact. The sample grid found 1,196 hits, all detected by the arc search at or before the sampled time. For another 512 rotating cylinder pairs the grid found 300 contacts. The search caught all 300 and returned 301 entries, each accepted by the discrete manifold solver. The grid can miss narrow intervals. Neither experiment establishes exact earliest times.
- For perpendicular cylinder prisms, Z3 searches for a shared coordinate along the common perpendicular. The other two coordinates are clamped to the opposing caps. The test uses rationalized trigonometric coefficients for the 64-gon edges and avoids the production separating-axis code. These 96 paths check one relative orientation and the prism approximation. They do not establish accuracy against smooth cylinders.
- The plane-step checks prove that for a positive initial gap d, the selected root of `d − ct + kt²` is positive and no earlier nonnegative time reaches the plane. They cover both signs of closing speed c and the two rejection branches. This assumes a valid separating plane and exact real arithmetic. It does not prove convergence of the sequence of planes. The [integration tests](../tests/cylinder-crossing.test.ts) distinguish geometric entry from the earlier time when the ordinary solver's contact tolerance first applies.
- [Lean](lean/Sweep.lean) reconstructs the sphere-pair center path from the vectors. For an accepted bracket, every rational time from zero through the lower bound is separated and the upper bound is touching or inside. Width is at most 10⁻⁷ of an interval. The generator checks four linear paths and a ballistic turnaround with dyadic bounds on either side of the computed time. A deliberately incorrect exit bracket must fail.
- [Integration tests](../tests/sphere-crossing.test.ts) check the split, rebound, elapsed time, filters and repeated impacts in a sparse scene. The formal checks cover the mathematical predicates and specific outputs. Broad-phase enumeration, the full floating-point implementation and the physical validity of a scene remain outside the proof.

### Rotation bounds

Run `node --import tsx verification/rotation.mjs` to check 4,096 seeded paths. The script calls the native integrator from the same initial state at each endpoint and midpoint. It tests speed and midpoint chord error on 16 intervals per path. Cases include unequal moments of inertia, off-diagonal tensors, rotations beyond half a turn and torque. These numerical checks cover the engine’s predicted poses. They do not prove the accuracy of the integrator against continuous physical motion.

For normalized time u and step duration h, the torque half kick gives angular velocity w(u) and angular momentum L(u) affine in u. The midpoint orientation Q rotates the initial pose through rotation vector h u w(u)/2. The full rotation vector is u W(u), where W = h Q I⁻¹ Qᵀ L and I is the body-space inertia tensor. For a rotation vector q, differentiating its skew matrix exponential and using orthogonality bounds the operator norms of the rotation derivatives by |q′| and |q″| + |q′|². [The implementation](../src/physics/arc-crossing.ts) applies those bounds to Q and then uses the product rule on W.

For each material point at distance r from the pivot, multiply the second derivative bound by r. Add the translational acceleration bound and sum across the pair. If both ends of a normalized interval of width d are separated on the same axis by more than this sum times d²/8, the chord interpolation error cannot close the gap. The search visits earlier intervals first. [Regression tests](../tests/driven-crossing.test.ts) include an orbiting child, an asymmetric tumbling box and a force couple starting from rest.

When two faces turn together, a fixed plane can fail to separate even very short intervals. The solver also interpolates the endpoint normals. For each pair of material points, the extra projection error is at most one quarter of the change in normal times the length of the relative displacement chord. [Sweep.rotatingClear](lean/Sweep.lean) proves the resulting exclusion rule for rational inputs, given the endpoint gaps, a bound on the cross term and a bound on the projected deviation from the chord. The theorem assumes those bounds. The TypeScript calculations supplying them and floating-point rounding remain outside the proof.

For two skew cylinders, the inscribed prisms turn with the common perpendicular. In local interval time let c be the cross product of their unit axes, s the sum of axis speed bounds, and k the sum of second derivative bounds. Then |c″| ≤ M = k + s². The chord’s minimum distance from zero minus M/8 bounds |c| from below. Where this stays above the parallel threshold, [rimError](../src/physics/cylinder-pair.ts) bounds the derivatives of u = c/|c| and v = axis × u. Only the transverse part of c′ turns u. The chord velocity differs from c′ by at most M/2. Intervals that could cross the parallel threshold require further subdivision unless enclosing round cylinders certify separation. This argument assumes exact arithmetic. The search has finite depth and a work budget, and the skew model can miss a grazing hit on an ideal circular rim.

An independent check in [oblique.mjs](oblique.mjs) tilts a cylinder around Y against a tall post on X. The common perpendicular runs along Y, placing a rim vertex at maximum X. Its reach is r cos θ + h sin θ, where r is radius and h is half-height. Solving for the first angle gives an analytic reference without calling the manifold solver. The search matched 64 hits and 64 misses, with maximum normalized time error below 2 × 10⁻⁹. This reference covers the prescribed tilt geometry only.

The [sparse scene test](../tests/driven-crossing.test.ts) places 33 independent pairs in permuted lanes. Their spacing excludes cross-lane contacts. The moving cylinders pass through the maximum support angle at three distinct times. The expected set comes from the authored clearances before simulation. Comparing that set against the entire frame checks the broad phase and the solver’s repeated searches after impact. The fixture expects 17 hits and 16 misses.

### Interacting rigid bodies

Run `node --import tsx verification/transfer.mjs` to check the native [entry timing mode](../docs/PHYSICS.md#resolve-at-first-entry). The script creates 128 seeded scenes of six equal-mass, frictionless bodies moving along X with unit restitution and zero gravity. All six sphere, cylinder and box pair types occur. Each body spans 2 mm along the line of travel.

In a centered elastic impact, equal masses exchange velocities. Subtracting 2 mm times the initial rank from each center reduces the problem to point trajectories. Let these lines pass through each other. At each crossing, the number of other lines to its left gives the index of the first body in the colliding pair. Sorting the final positions and restoring the offsets yields predicted centers and velocities without consulting the solver.

The reference predicted 604 crossings across 441 unique pairs counted per scene. Each scene runs once with the [ordered impulse log](../docs/PHYSICS.md#ordered-impulse-log). For every crossing, including repeated encounters, the script checks pair order, solver time and normal impulse. With unit masses the expected impulse magnitude equals the incoming relative speed. It also checks the split count, complete frame pair set, final centers, velocities and spins. Across these fixtures the maximum solver time error was below 4 × 10⁻¹⁴ s and the maximum impulse error below 1.6 × 10⁻¹² kg·mm/s. The fixtures exclude simultaneous impacts and assume straight paths between collisions. This measures solver times under entry timing. The separate impact pose probe uses a contact tolerance and can report a slightly earlier time.

Run `TEST_LEAN=1 node --import tsx --test tests/contact-timing.test.ts` with Lean installed. The [tests](../tests/contact-timing.test.ts) also check a deflection off the original travel line into a rotated box. Lean validates the sphere entry bracket. The second collision and resulting velocities are numerical comparisons against analytic predictions.

## Fixed triangle mesh crossings

Run `uv run verification/contact.py`. The [fixture](crossings.mjs) calls the native [mesh entry solver](../src/physics/mesh-contact.ts) directly. The [independent checker](contact.py) uses 64 paths per primitive, each clear of the surface at both endpoints. It includes a reversed stack of panels, a gap between panels, tangency, a turnaround under acceleration, edge passes and seeded paths against sloping triangles.

| Moving shape | First contacts | Clear paths |
| --- | ---: | ---: |
| Sphere | 18 | 46 |
| Box | 31 | 33 |
| Inscribed 64-sided cylinder prism | 37 | 27 |

For a sphere, the checker minimizes squared distance over the closed triangle by testing vertices, bounded edge minima and the interior solution of two normal equations. For a box or prism it asks whether a point with nonnegative triangle weights summing to one satisfies every half-space of the moving solid. Integer quaternion coefficients encode the fixed orientation. The prism uses rationalized trigonometric coefficients.

Z3 must rule out any contact earlier than the reported fraction minus 10⁻⁷ and find one by the fraction plus 10⁻⁷ within the step. For a miss it must exclude the entire step. Each shape also has four negative controls. The checker must reject a missing entry, an early entry, a late entry and an invented hit in the gap. An undecided query fails the run.

These checks cover 192 specific translating paths. They do not establish correctness for arbitrary meshes, rotations during a step, smooth cylinders, the broad phase or the impulse solver. [World tests](../tests/mesh-crossing.test.ts) separately exercise split counters, timing probes and rebound velocity.

## Attachment loads

In [Strand.lean](lean/Strand.lean), `Attachment.inertia` checks the point mass tensor against the torque of a rotational velocity correction. `Attachment.balance` checks that a centered translation and spin solve gives the requested momentum and angular momentum about the original center, assuming the two centered equations hold. This leaves numerical matrix inversion and construction of the right-hand side to the implementation tests.

`Attachment.freeFall` proves that the implicit position predictor follows an initially co-moving target under common uniform gravity for any rigid translation over the interval. The velocity history uses the end velocity times the step duration. The correction for the difference between this value and the actual rigid displacement must enter the same damping term as gravity. Applying damping to just the displacement correction produced a spurious 0.084 mm transverse bend in a one-second test.

[Tests on both backends](../tests/strand-load.test.ts) bound this bend below 0.0001 mm. Two 1 kg nodes 2 mm off center produce 19.62 N and 39.24 N mm on a fixed carrier. A 700 kg mm/s axial impulse on a 1 kg carrier with 6 kg of nodes gives 100 mm/s after coupling. These deliberately heavy fixtures test discrete balances. They do not calibrate the material or certify energy stability over a full simulation.

The Lean generator also [records](carriers.ts) both native carriers over all 40 ticks of the [coasting brush benchmark](../benchmarks/fibers/README.md#carrier-reaction). Each freely rotating box carries one layer. There is no gravity, rigid contact or other external load. [Carrier.lean](lean/Carrier.lean) reconstructs the box inertia from its mass and dimensions. It rotates measured world spin into principal axes and rotates the resulting angular momentum back to world space. Quaternion squared norms must differ from one by at most 10⁻¹². All observations use exact binary64 values encoded with a common integer scale per record.

The checker multiplies the reported tick averages by the tick duration and compares with the changes in linear and angular momentum. Allowed residual norms are 10⁻⁸ kg mm/s and 10⁻⁸ kg mm²/s respectively. Two negative cases independently remove force and torque while retaining the same observed motion. This checks the reported totals for those 80 native observations. The separate [scene check](#verify-fiber-reactions-in-your-scene) covers individual substeps and additional shapes. Coupled energy stability remains open.

## Moving strand checks

The [continuous search](../src/physics/strand-sweep.ts) holds two link parameters fixed while considering time. Let F be squared separation minus squared combined radius plus the solver tolerance. Over one interval the relative displacement is affine, so at normalized time u the gap equals the chord between endpoint gaps minus u(1−u) times squared relative travel. Squared travel is convex in each link parameter. The largest of the four endpoint combinations bounds every material point pair.

[Lean](lean/Strand.lean) proves the chord identity and an interval exclusion rule over rationals. Given lower bounds a² and b² on the endpoint gaps, if travel squared is at most (a+b)², the gap stays above or equal to ((1−u)a−ub)². Thus the interval cannot contain a negative gap. The generator loads this after the common vector definitions in Sweep.lean. Numerical minimization, rounding and solver ordering remain outside that proof.

For a single swept contact, `Strand.nodeWork` proves the normal momentum change and the change in twice kinetic energy of a mobile node under a signed impulse along a unit normal. `Strand.projection` combines four such work terms. Let D be the sum of squared mobile interpolation weights times inverse node masses. Let P be the pinned contribution to relative normal speed. Assuming D ≥ 0 and an impulse J solving the closing-speed equation, the outgoing normal speed is zero and twice the mobile kinetic energy change equals −2JP − J²D. Moving roots can supply work. `Strand.freeMomentum` proves cancellation of signed impulses when both mobile weight pairs sum to one. These are rational identities for a frozen contact. The entire simulation also includes springs, damping, length projection and repeated contacts.

For dynamic roots, `Strand.sharedAxis` proves the velocity response and kinetic work of two signed loads on one translational or principal rotation axis. Squaring their sum retains the cross term. `Strand.sumWork` combines independent axes. `Strand.coupled` proves that the combined mobile and rigid energy gain is bounded by work from prescribed motion, assuming a nonnegative effective inverse mass and the solved normal equation. The proof assumes correct axis coefficients and excludes time integration and floating-point error. [A rotating sphere test](../tests/strand-reaction.test.ts) checks the signed couple and energy loss using both actual backends. [Perpendicular links](../tests/strands.test.ts) check off-center impulses, unequal masses and a moving child.

The [exact oracle](contact.py) independently asks Z3 whether two perpendicular translating links can overlap for any pair of link coordinates and any time up to the proposed entry. The 96 fixtures span five mass ratios, equal and unequal widths, misses past a tip and a moving root. All 64 entries agreed within 10⁻⁷ of a substep. Separately, the checker recovers the interior witness analytically and compares every outgoing velocity component at the reported sample to 10⁻¹⁰ in substep units. It checks mobile momentum to 10⁻¹² for free contacts and to 10⁻¹⁰ after accounting for the pin impulse in driven cases. Kinetic energy must decrease after subtracting supplied work. A negative control asks Z3 for a case where ignoring mass fails to close the gap.

## Connecting equations to the engine

- For each of 256 seeded or boundary pairs, [Node](pairs.mjs) runs one production contact pass. Z3 independently asks whether any two points on the tapered links overlap beyond the squared-gap tolerance, using bounded real parameters. Half of the fixtures use equal widths in one layer. The other half use unequal widths across two layers. For middle radii a and b and parameters s and t measured from each middle, the contact width is a(1−s) + b(1−t). The checker counts all four link combinations and checks that no squared deficit exceeds the reported maximum by more than 10⁻¹² mm². Python reconstructs the witness from its exact binary fractions and checks the attained value to the same tolerance. The oracle shares no sorting, boundary search or stationary point logic with the engine. Inputs use binary fractions. The zero-width outer endpoints and the tolerance are shared modeling assumptions.
- [Rigid impact tests](../tests/impulse-verification.test.ts) run 768 mass, speed and restitution combinations through the native constraint. They also exercise the resting threshold, separating bodies and an additional iteration.
- [Strand tests](../tests/strands.test.ts) check crossing, parallel overlap, root anchoring and link lengths after integration. The three existing scene hashes check the default path separately.

A passing run gives mathematical guarantees under the listed assumptions and finite evidence about floating-point behavior. It cannot establish physical accuracy against real materials. For that, record measured trajectories and compare errors while varying the step size, contact density and material parameters.

## Rotation and runtime checks

The exact checks also cover the change in angular momentum and rotational kinetic energy along one principal axis under an impulse. They establish the normal rebound speed and the sign of impulse work for a positive effective inverse mass and a frictionless isolated approach. These local identities assume a fixed normal and moment arms during the solve. They leave the construction of the inertia tensor and the mapping between coordinate frames to numerical tests.

The [runtime audit](../src/physics/impact-audit.ts) reads velocities, spin and principal inertias before and after the main native rigid velocity solve. It checks the final accumulated normal and tangential impulses against unilateral contact and Coulomb bounds. Each body’s observed changes in linear and spin angular momentum must match the sum of the applied impulses and moments. This catches incorrect distributions of force even when the net impulse is correct.

Two-point checks establish how angular impulses add and how the resulting work depends on the total impulse. The tangent plane identities and scalar bound show that combining admissible friction impulses in a common plane preserves their summed budget. Each point is still checked separately because excessive impulses can cancel.

The normal work check assumes an incoming or stationary point. Dropping that assumption produces a counterexample. A point starting at +0.5 mm/s can finish at zero with a positive impulse when other constraints act on the body. Unilateral complementarity alone allows positive work at that point. The verifier therefore monitors kinetic energy across connected groups of dynamic bodies, excluding groups driven by moving supports. This numerical check does not prove global passivity.

[Fault injection tests](../tests/impulse-verification.test.ts) corrupt velocities, spin and point impulses. [Integration tests](../tests/native-physics.test.ts) exercise coupled contacts, sliding spheres, off-center strikes, stationary targets, the rolling cylinder and sparse output. See [agent profiling](../docs/PHYSICS.md#native-impact-checks) for fields, units and exclusions.

## Contact solver optimizations

The friction solver uses the sum of absolute tangent components as an upper bound on their Euclidean length. If that bound fits inside the friction budget with room for rounding, the impulse needs no radial clamp. The exact checks cover this sufficient condition and the zero-load case. The latter must clear any previously accumulated friction. The numerical regression compares paired tangent updates with sequential scalar updates on both moving and fixed supports.

Later penetration correction passes for a previously resolved box pair still evaluate the separating axes. They omit the contact polygon because the impulse rows were built on the first pass. The [box regression](../tests/native-physics.test.ts) compares normals and depths for separated, grazing, overlapping and rotated boxes. The [contact benchmark](../tools/contact-benchmark.ts) compares complete sampled replays and audit counts between builds.

## Solver convergence and breakpoints

For an individual frictionless normal row with positive effective inverse mass, freeze the other rows. The quadratic objective differs from squared distance to the unconstrained impulse optimum by a positive scale and an additive constant. Z3 verifies that moving toward this optimum with a relaxation factor strictly between zero and two and projecting onto nonnegative loads preserves feasibility and decreases this objective whenever the load changes. A factor of three admits a counterexample. This local result gives no fixed pass count for an entire coupled system.

For a simultaneous elastic strike on a line of N equal masses, let the incoming speed be V and assume all followers leave at a common speed. The first contact must separate at V. Conservation of momentum gives a follower speed of 2V/N and a leader speed of 2V/N − V. The verifier checks follower speed and kinetic energy. [Numerical tests](../tests/violation.test.ts) compare every final velocity at 4, 8, 16, 32, 65, 66, 128, 256 and 512 bodies. The [stress scene](../examples/contact-stress.json) checks unequal masses through both simulation and sandbox replay.

## Coupled normal blocks

Two outer bodies of unit mass contact one middle body of inverse mass k. For collinear, frictionless contacts the diagonal inverse effective masses are 1 + k and the coupling is −k. The determinant is 1 + 2k. Both contacts can be solved simultaneously for every positive k in exact arithmetic. Z3 checks the determinant, impulse signs, common follower speed and kinetic energy for the stated elastic targets. A second check establishes that nonnegative loads and separating slacks with zero dot product are complementary in the two-row case.

The [three-sphere sweep](../tests/violation.test.ts) tests ten powers of ten from 1 through 10⁹ on three axes, with both body orderings and four restitution values. The simultaneous solution predicts a common follower speed of (1 + e)kV/(2k + 1) for incoming speed V and restitution e. The test checks all three velocities within 10⁻⁸ mm/s and requires zero audit failures. The production solver checks candidate rows against a matrix residual bound including floating-point cancellation, then refines from actual velocities. The independent runtime audit retains its existing tolerances.

[Contact tests](../tests/impulse-verification.test.ts) cover release, activation, reversed body order, angular coupling and singular fallback. The [incompatible supports](../examples/incompatible-supports.ts) example supplies an impossible separation condition verified over exact numbers. Both agent commands must stop and identify the same failure. None of these results proves convergence for arbitrary 3D contact networks.

## Sparse contact elimination

For a pivot with two neighbors, Z3 checks that eliminating the pivot preserves the quadratic form and correctly transforms the right-hand side. The cross coefficient changes by −mn for normalized column entries m and n. If either entry vanishes, the update can be skipped. Deliberately omitting the update for two coupled neighbors produces a counterexample even when their original cross coefficient is zero.

These are local algebraic identities. The [solver tests](../tests/impulse-verification.test.ts) separately exercise floating-point elimination on a branching tree and check that a dense group exceeding the work budget leaves impulses untouched. Neither check proves convergence for arbitrary contact networks.

## Lean impact certificates

The optional proof path uses Lean 4.24.0 and its standard library. With Lean available on PATH (or via elan), run from studio in a shell that stops on failure.

```sh
(
  set -e
  cd verification/lean
  output="$(mktemp -d)/Observed.lean"
  node --import tsx generate.ts > "$output"
  lean -DwarningAsError=true "$output"
  echo "$output"
)
```

The generated file is self-contained. A second reviewer can run Lean on it without Node, the engine, Z3 or any network access once the pinned toolchain is installed. The Linux simulation workflow regenerates it from the current checkout. The proofs use kernel reduction for concrete observations. The final commands print the axioms used by the general results and one observation per family.

[Impact.lean](lean/Impact.lean) proves identities for any integer masses and velocities. Scale rational quantities by common denominators for each dimension. With outgoing normal velocities x and y, let dp be the signed momentum error and ds the signed error in x − y relative to target t. The identities give each outgoing velocity and the energy change in terms of dp and ds. For positive masses, zero errors and a target whose magnitude does not exceed the incident relative speed, twice kinetic energy cannot increase. The central impact theorem derives that target bound from the same piecewise rule used for observations, including the resting threshold and restitution in quarters from 0 to 1. It concerns the ideal solution.

[The generator](lean/generate.ts) records the 768 individual [native constraint results](central.ts) as separate theorem statements. Mass is scaled by 8, restitution by 4, and velocity by 2⁶⁴. Conversion fails if the round trip changes a value or the scaled value is nonintegral. Lean computes the target for a 1 mm/s resting threshold and checks the following absolute limits in the original units using exact integer comparisons.

| Quantity | Allowed discrepancy |
| --- | ---: |
| Relative normal speed | 10⁻¹¹ mm/s |
| Linear momentum | 10⁻¹⁰ mass units × mm/s |
| Increase in twice kinetic energy | 10⁻⁹ mass units × (mm/s)² |

Three false observations must be rejected. They exercise momentum drift, missing rebound and energy injection at high common speed. The certificates establish bounded errors for the numbers in the file. Their provenance depends on the generator and the run. They do not verify the TypeScript implementation for arbitrary inputs, the floating-point hardware, collision detection or friction.

### Friction and spin

[Friction.lean](lean/Friction.lean) proves that a feasible impulse opposing final slip with saturated work minimizes the dot product with that slip over the entire friction disk. The proof compares against arbitrary feasible alternatives. A second theorem shows that an opposing impulse cannot increase combined tangential and rotational kinetic energy for a unit mass with a unit normal lever, diagonal inertia, no initial spin and a stationary plane.

The same command generates 75 [oblique observations](friction.ts) with three inverse inertia pairs, five velocity pairs and five friction coefficients. Lean checks the recorded outgoing velocity, spin and load against the impulse within 10⁻¹⁰ in the corresponding units. The cap is twice the coefficient because the prescribed normal impulse is two. The squared impulse limit and maximum dissipation condition each allow 10⁻⁹ in their respective units. For cap B, slip s, impulse j and tolerance ε, the checker tests B²‖s‖² ≤ (ε − j·s)² and ε − j·s ≥ 0. This avoids a rounded square root. An additional negative control omits friction entirely.

The native runtime audit evaluates the same work condition with a scale-dependent tolerance and reports `frictionWork`. In the unit fixture with initial tangential velocity (4, 3), inverse moments (4, 2) and coefficient 0.5, the previous axis-specific step left an excess of 0.03831 against a tolerance of 5.39 × 10⁻⁹. The common step passes. The proof covers the stated contact assumptions. Convergence of the iterative solver on arbitrary coupled scenes remains open.

### Chains with friction

[Chain.lean](lean/Chain.lean) proves by induction that a sequence of tangential impulse changes leaves a normal speed unchanged when both cross responses vanish at every update. The premise applies separately to each normal row. It also proves the equal-mass axial speed and energy identities from conservation of momentum, a common follower speed and elastic opening at the first contact. The proof assumes the contact pattern. It does not predict which points will remain loaded or guarantee iterative convergence.

The [chain observations](chains.ts) exercise the native scene solver at tick three, with 16, 128 or 512 unit spheres, friction 0.5 and initial striker spin 0, 12 or 900 rad/s. Each certificate checks every axial velocity and the first contact's spin change. Low spin cases must stick. At 900 rad/s the striker must slide with a saturated tangential impulse. Integer checks use a tolerance of 10⁻⁹ on each stated residual, with spin balance and sliding impulse expressed at twice their physical scale. A deliberately slow follower must fail.

At c89d736, friction excluded every group from normal refinement. With 512 spheres and zero spin, the peak axial speed error was 23.3745 mm/s and 74 normal speed checks failed. After checking cross responses and projecting against the updated loads, the same case had peak error below 4 × 10⁻¹³ mm/s and no audit violations. The direct path conservatively rejects even small nonzero cross responses.

### Bent impacts

The [bent fixture](bent.ts) places a light sphere between two unit masses. The normals are no longer parallel. Friction on either sphere can change the other contact's normal speed. At 195aa16 the runtime audit flagged 14 of 15 planar cases at a 1,000-to-1 ratio. All 15 now pass, as do the corresponding 15 cases with initial striker spin around Y. A separate test varies the middle mass from 0.1 to 0.0001, the initial spin over three values, friction over twelve values and the second contact direction over three values. All 432 cases passed the runtime audit locally.

[Bent.lean](lean/Bent.lean) checks the 15 planar observations independently. The generator requires out-of-plane motion to vanish. The checker reconstructs both impulses from the outside spheres, checks both relative normal speeds, linear momentum, all three spin balances, positive load, the Coulomb bound and sticking or opposing sliding. A separate theorem proves that the opposing boundary impulse minimizes work in one tangent dimension. A negative control uses a saturated impulse with the wrong sign.

The checker works in integers scaled by 2⁶⁴ and bounds the displayed equation residuals at 10⁻⁸ after removing the factor of 25 used for directional projections. It permits up to 10⁻⁹ kg·mm²/s² total kinetic energy gain including rotation. The largest positive discrepancy measured from the exact scaled observations was 3.123 × 10⁻¹³ kg·mm²/s², starting from 7,200. A strict zero-gain test failed for some of these floating-point values. The integer energy expression uses 10,000 times physical energy, accounting for the middle mass and the sphere inertia. The proof does not establish convergence of the Newton iterations.

### Banded friction systems

[Band.lean](lean/Band.lean) proves bounds on the possible nonzero columns during partial pivoting. For half-bandwidth B and pivot i, only rows through i + B can supply a pivot. Their rightmost live column is at most i + 2B. Swapping rows and taking linear combinations within this window preserves the envelope for the next pivot. A separate lemma checks the compact array offsets. These are structural bounds under the stated sparsity assumptions. They do not establish numerical conditioning or convergence.

The [matrix tests](../tests/impulse-verification.test.ts) force pivots at the bottom of the search window for five bandwidths and compare against known solutions. [Simulation tests](../tests/violation.test.ts) vary the bend position, friction, spin and ordering over 144 cases, checking the audit, transmission to the last sphere, storage bounds and agreement of every measured velocity and spin component under reversal.

## Verify fiber reactions in your scene

Use `simulate` from the CLI, SDK or MCP with a native dynamic body, `physics.strandNodeMassKg` and one or more attached layers with dynamics. This example reads the [coasting pads](../examples/paired-brush.ts) into an isolated project. Tick 20 falls between the two requested frames.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module -e "import {coastingBrush} from './examples/paired-brush.ts'; console.log(JSON.stringify(coastingBrush('native',1e-6)))" > "$AGENTIC3D_HOME/pads.json"
  npm run -s open -- "$AGENTIC3D_HOME/pads.json" > /dev/null
  npm run -s x simulate '{"steps":25,"stride":25,"certificate":{"carrier":"lower","tick":20,"check":true}}'
)
```

The version 4 packet records the effective collider shape, full dimensions, mass and substep duration. The selector names the carrier body. Other contact selectors cannot be combined with it. Each entry in `carrier.samples` gives the motion immediately after rigid integration and again after strand reactions. Gravity, external forces and rigid impacts have already acted at the first reading. Each layer contributes the sum of its attachment and swept pin impulses divided by the substep duration. The checker requires consecutive one-based substeps and a consistent list of distinct layers.

[Carrier.lean](lean/Carrier.lean) sums the layer vectors in integer arithmetic and derives inertia from the full dimensions of the collider. The sphere uses the largest diameter. The Z cylinder uses the larger transverse diameter. The [same residual bounds](#attachment-loads) apply to every substep independently. `carrierChecks` counts substeps. A rejection's `failedSample` is the zero-based index into `carrier.samples`. The JSON digest and the [independent checker](#check-contacts-from-your-scene) work as for contact certificates.

A passing result establishes the net linear and angular balances for the recorded transitions. Equal and opposite errors across layers can cancel. It cannot authenticate the scene or prove individual layer attribution, the peak selection algorithm or the preceding rigid solve. The [tests](../tests/contact-certificate.test.ts) exercise all three shapes with two layers and gravity, compare the captured and uncaptured frames and perturb a force to check rejection.

### Verify a constrained brush

A dynamic carrier with `rotationAxis` produces a version 22 packet. Each sample includes a world angular impulse `reactionKgMm2S` in kg·mm²/s. The recorder estimates this impulse from the carrier’s angular momentum change minus the integrated layer torques on locked axes. The total torque applied by the layers remains in their individual `torqueNmm` readings.

[Lean](lean/ConstrainedCarrier.lean) reconstructs the initial and final angular momentum using the collider inertia and orientation. The pose must remain fixed during the instantaneous fiber solve. Spin must respect the selected axis before and after the solve. The reaction must be zero along a free axis even if the carrier is stationary. These conditions imply [zero constraint work](lean/RotationReaction.lean). The checker compares both linear and angular momentum changes against the signed sums of the loads, including the inferred reaction. A matching total can still conceal compensating errors in individual layers.

Run from `studio` to tilt one moving pad, allow spin about world X, attach a second fiber layer and replay the proof from the saved scene and digest.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  scene="$AGENTIC3D_HOME/brush.json"
  result="$AGENTIC3D_HOME/result.json"
  node --import tsx --input-type=module > "$scene" <<'JS'
import { coastingBrush } from './examples/paired-brush.ts'
const scene = coastingBrush('native', 1e-6)
scene.physics.bodies.lower.rotationAxis = 'x'
scene.parts.lower.rotation = [3, 2, 5]
scene.fibers.extra = { ...scene.fibers.coarse, seed: 454, count: 21 }
console.log(JSON.stringify(scene, null, 2))
JS
  npm run -s open -- "$scene" > /dev/null
  npm run -s x simulate '{"steps":25,"stride":25,"certificate":{"tick":20,"carrier":"lower","check":true}}' > "$result"
  observations="$(node -p "require('$result').certificate.observations")"
  digest="$(node -p "require('$result').certificate.sha256")"
  npm run -s physics:check -- "$observations" "$digest" "$scene"
)
```

Expect `sceneReplayed: true`, two carrier checks and two reaction checks. For the first substep the observed X spin changed from about 0.14278 to 0.15696 rad/s. The inferred angular reaction was approximately [0, 0.04343, −0.00629] kg·mm²/s. The [analytical tests](../tests/strand-load.test.ts) independently check the recoil calculation on both backends. The [certificate tests](../tests/contact-certificate.test.ts) alter the applied torque and reaction together to exercise the free-axis check.

## Check contacts from your scene

The CLI, SDK and MCP share the `simulate` command. Add `certificate` to select native rigid contact points at one tick. The example uses a temporary workspace and checks an unsampled tick.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/contact-stress.json > /dev/null
  npm run -s x simulate '{"steps":6,"stride":6,"certificate":{"tick":3,"pair":["left","middle"],"check":true}}'
)
```

Lean 4.24.0 is needed only for checking. The checker looks in `studio/.local/lean-4.24.0/bin` and then on PATH. It runs from `verification/lean` so elan can use the pinned toolchain. Omitting `check` exports the files with status `unchecked`. Inline verification returns `verified`, `rejected` for a false assertion, or `error` for checker problems. Inspect `certificate.status` even if simulation succeeded. For a rejection, `failedSample` is a zero-based index into the JSON samples. The checker has a 60 second timeout.

Tick, substep and subdivision count from one. Point indices start at zero in each manifold. Only tick is required. The optional pair can be given in either order. Capture includes all matches even when stride skips that tick. If the simulation stops too early, the selection is empty or it exceeds 256 samples, the command fails. Narrow the filter with `pair`, `substep`, `subdivision` or `point`. Rapier has no compatible impulse capture. To compare on native, explicitly request `"backend":"native"` for the run.

The response includes the revision, a SHA-256 of the scene JSON with run overrides, the JSON and Lean paths, and both file digests. To review an exported packet from a collaborator, use the local checker and a digest obtained from a trusted source.

```sh
npm run -s physics:check -- /path/to/observations.json EXPECTED_SHA256
```

The digest argument is optional. This command validates up to 1 MiB of JSON, rebuilds numeric assertions against the local [contact specification](lean/Contact.lean), and runs Lean on a fresh temporary file. It ignores any supplied Lean source. A nonzero exit means verification did not succeed. Compare the returned Lean digest with the original to detect specification changes. Digests alone cannot establish provenance.

### Verify contact materials and replay a scene

A native rigid packet includes a material table for exactly the bodies in the selected samples when any uses a restitution curve. Use `materials:true` to include constant materials too. Version 17 adds `materialChecks`, one per point. [Material.lean](lean/Material.lean) projects incoming relative velocity onto the normal, clamps closing speed at zero, interpolates each curve with fixed endpoint values outside its range, and checks the pair means. Integer cross multiplication avoids floating-point interpolation. The absolute restitution tolerance is 10⁻¹². Friction tolerance is 10⁻¹² times one plus the pair mean. A sufficiently steep curve can expose rounding differences.

The [material proofs](lean/MaterialBounds.lean) run with the [combined Lean generator](lean/generate.ts). They quantify over the exact checker definitions. They cover arbitrary integer speeds and valid material lists, including scalar inputs and clamping beyond either endpoint.

| Theorem | Guarantee |
| --- | --- |
| `Material.evaluateBounded` | Each material yields a positive denominator and a coefficient in [0, 1]. |
| `Material.pairBounded` | The mean used by the checker also stays in [0, 1]. |
| `Material.pairSymmetric` | Exchanging bodies gives the same numerator and denominator. |
| `Material.reboundBounded` | For every accepted rigid observation with normal impulse above 10⁻¹¹ kg·mm/s, the final relative normal velocity lies between −10⁻⁸ mm/s and the initial closing speed plus 10⁻⁸ mm/s. |

The final theorem follows from the contact predicate alone and also applies to scalar packets without a material table. Below or at the impulse cutoff, unloading points can separate faster. These local guarantees leave tangential motion, system energy and the accuracy of the floating-point implementation as separate checks.

The [platform fixture](../tests/restitution-curve.test.ts) pins revision 1 and a 200 mm/s sphere impact halfway between two knots. Its material mean is 0.4 and its expected rebound is 80 mm/s. The simulation workflow compares SHA-256 digests for both the observation packet and generated Lean source on each OS. If a digest changes, compare the packet, formula and specification before updating the fixture. A specification edit can change the proof source digest alone. Run the fixture locally with `TEST_LEAN=1 node --import tsx --test --test-name-pattern='shared platform fixture' tests/restitution-curve.test.ts`.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/glancing.json >/dev/null
  npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"materials":true,"balances":"inertia","sweeps":true,"check":true}}'
)
```

Use the returned `observations` path and `sha256` to reproduce that run. For independent review keep the expected digest separately from the packet.

```sh
npm run -s physics:check -- /path/to/observations.json EXPECTED_SHA256 examples/glancing.json
```

Supply a trusted scene with the effective run settings, including backend and overrides. The checker hashes the schema-parsed scene in JSON serialization order, starts a fresh simulation at step zero and compares the complete parsed packet at the requested tick before checking the equations. A match adds `sceneReplayed:true`. Pin the engine build and runtime for replay. The revision number comes from the packet. Replay checks the selected observations only. It cannot establish database history, recover unobserved contacts or establish that the material data fit real measurements.

### What the packet proves

Recorded vectors are the contact normal, relative point velocities before and after the main rigid velocity solve, and the accumulated world impulse on the first body. Each finite binary64 component is decoded exactly into an integer with a shared power-of-two denominator per sample. Lean checks the squared normal length within 10⁻¹² of one, coefficient ranges, compressive load, Coulomb limit, friction direction and the thresholded restitution target. Loads up to 10⁻¹¹ kg·mm/s may separate faster. Absolute speed and impulse tolerances are 10⁻⁸ in mm/s and kg·mm/s. The work tolerance is 10⁻⁸ times the greater of one and the friction budget in these units. This fixed specification differs from the runtime audit's scale-dependent tolerances.

A checked packet establishes these inequalities for the listed observations. It does not establish whether every collision was detected, whether the supplied velocities came from the claimed scene, or whether the solver conserves energy or momentum across the whole system. Request `profile:true` for the separate runtime group checks. The emitter and checker tests run with `TEST_LEAN=1 node --import tsx --test tests/contact-certificate.test.ts`.

### First entry for a scene collision

Request `certificate.sweeps` on the tick where the native sphere solver splits an interval. The following example also checks the impulse, body balances and energy.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/glancing.json > /dev/null
  npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"sweeps":true,"balances":true,"check":true}}'
)
```

The version 3 packet retains the selected contact samples. Only the pair that triggered each split carries a `sweep`. For tied candidates the first encountered pair supplies the observation. The response counts these as `sweepChecks`. A selection with no such pair fails. Ordinary endpoint contacts still get the point checks. Use `pair` to isolate a graze when balances are off.

Each sweep stores relative center position `p`, linear and quadratic displacements `v` and `a` in mm, summed `radius` in mm and the solver's `fraction` of the remaining interval. This fraction is local to that search, unlike the tick fraction in an impact capture. The checker brackets it by ±2⁻²⁶ clipped to [0,1]. At the recorded fraction, center displacement must agree with radius times the recorded contact normal to within 10⁻⁸ times the radius in Euclidean norm.

For the lower bound L, let q = p + vL + aL². Lean checks that q lies outside the sphere and that q·(v + (L+t)a) ≤ 0 at t = 0 and t = L. This expression is affine in t, so it stays nonpositive in between. The displacement from q to any earlier point has nonnegative projection on q and cannot bring the centers closer. The upper bound must have squared separation at most r².

This sufficient test may reject a real contact if the trajectory curves around the sphere, grazes it for less than the bracket width or only touches at a single instant. A rejected sweep identifies a failed predicate at `failedSample`. It does not diagnose which input is wrong. The proof uses the supplied relative trajectory and does not reconstruct it from scene forces or rule out an earlier hit by a different pair.

### Body and group balances

Set `certificate.balances` to true for a version 2 packet. For example, after opening `examples/contact-stress.json`, run the following from studio.

```sh
npm run -s x simulate '{"steps":6,"stride":6,"certificate":{"tick":3,"balances":true,"check":true}}'
```

At tick 3 this example produced five contact points, nine dynamic body checks and four connected group energy checks. The response reports these counts as `points`, `bodyChecks` and `energyChecks`. Repeated appearances of one body in different solver subdivisions count separately. The same `physics:check` command checks older and newer packet versions. Existing point-only packets remain version 1.

Balance capture requires every pair and manifold point in a selected subdivision. Use `substep` and `subdivision` to narrow a busy tick. Pair and point filters would omit impulses needed for the sums, so they are rejected in this mode. The checker validates repeated endpoint states and rejects duplicate points. It rebuilds groups from the recorded pairs within each subdivision. Two bodies resting on the same fixed floor remain independent unless another dynamic body connects them.

[Balance.lean](lean/Balance.lean) uses the vector convention from [Contact.lean](lean/Contact.lean). Each group uses a common power-of-two denominator for its measurements. The checker performs the following additional checks.

- `relative` reconstructs the relative point velocity before and after the solve using each center velocity, spin and frozen lever arm.
- `body` checks the change in world linear momentum against the signed sum of point impulses. It checks angular momentum about the center against the sum of lever arms crossed with those impulses.
- `energy` computes kinetic energy as half the sum of velocity dotted with momentum and spin dotted with angular momentum. Across the connected group the gain cannot exceed the work supplied by moving supports, up to the stated tolerance. Each support contributes its point velocity dotted with the impulse on the dynamic body.

Vector residuals use a Euclidean tolerance of 10⁻⁸ in mm/s, kg·mm/s or kg·mm²/s as appropriate. The energy allowance is 10⁻⁸ kg·mm²/s². The file also proves the point-work identity and a kinetic energy identity assuming a symmetric mass or inertia map. On rejection, `failedCheck` names the assertion, `failedSample` locates the point or the first sample of the body or group, and `failedEndpoint` selects the zero-based pair member for a body failure.

The boolean option uses recorded momenta. A verified result applies only to the main rigid velocity solves represented in the packet. It cannot establish collision detection completeness or the accuracy of integration between subdivisions.

### Reconstruct contact momentum

Set `"balances":"inertia"` for version 16. This includes every ordinary [body and group check](#body-and-group-balances) and asks Lean to reconstruct the absolute momenta of each dynamic endpoint before and after the solve. A constant offset in both readings cancels in a momentum difference. Reconstructing each side independently exposes that error.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/glancing.json
  npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"balances":"inertia","sweeps":true,"formulas":[{"name":"load","expression":"impulse.n >= 0"}],"check":true}}'
)
```

The glancing example checks one split and one moving body. The coupled contact example above gives nine `inertiaChecks` across four groups. Each dynamic body contributes one check per selected solver subdivision. The pair and point filters remain unavailable because the balance checks need every load. Fixed and driven supports contribute work without dynamic inertia checks. On a rejection with `failedCheck` equal to `inertia`, use `failedSample` and `failedEndpoint` to locate the first recorded occurrence.

[Inertia.lean](lean/Inertia.lean) checks linear momentum m v and angular momentum R I Rᵀ ω. The [shape calculation](lean/Carrier.lean) uses the full collider dimensions and configured mass of a uniform box, solid sphere or solid cylinder with local Z axis. R comes from the recorded quaternion, whose squared norm must be within 10⁻¹² of one. Orientation remains fixed during an instantaneous impulse. Replay requires consistent mass, dimensions and shape across subdivisions, while allowing orientation to evolve between them.

For each momentum vector the Euclidean residual may be at most 10⁻⁸ plus 10⁻¹² times the sum of absolute predicted components, in kg·mm/s or kg·mm²/s. This tolerance applies to the reconstruction only. The separate impulse balance still uses its own absolute tolerance. The checker trusts the recorded collider, pose and contact selection. A passing record alone cannot authenticate the source scene or demonstrate that a real object's mass is distributed uniformly.

[InertiaSymmetry.lean](lean/InertiaSymmetry.lean) proves that the angular momentum map used by the checker is symmetric at fixed pose. The proof moves the world rotation across the dot product and applies symmetry of the diagonal principal moments. Substitution into `Balance.workChange` proves the rotational work identity for arbitrary initial and final spins using that map. This symbolic result concerns the exact scaled formula. The recorded state comparisons separately test the numerical implementation.

### Compound impact balances

In [Twin impact](../examples/twin-impact.json), two spheres moving at 12 and 24 mm/s hit opposite ends of a freely moving beam at tick 12. Each impulse acts 3 mm from the center along the beam. Their difference determines the angular response. The two simultaneous hits form one coupled solve.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/twin-impact.json > /dev/null
  npm run -s x simulate '{"steps":14,"stride":14,"profile":true,"certificate":{"tick":12,"balances":"inertia","materials":true,"check":true}}'
)
```

Expect two contact points, two material checks, two arm checks, three inertia checks, three body balances and one energy check. Use the native backend. Runtime profiling uses the same body grouping even without a certificate.

Version 19 keeps the physical part IDs in `pair`. Each dynamic compound endpoint names its root in `owner`. All impulses on that root in the same subdivision enter one linear and angular momentum balance. The ordinary `balances: true` mode uses the observed momenta. With `balances: "inertia"`, the observation stores one [assembly description](#compound-mass-and-spring-transfer) per root, shared across contact points and subdivisions. The checker enforces unique membership, consistent mass properties and one common before and after state for each body within a subdivision.

[CompoundImpact.lean](lean/CompoundImpact.lean) checks the root-relative lever arm by rotating the offset from the mass center to the part center and adding the part-relative `memberArm`. Both observed arms are world vectors in millimeters, captured before positional correction. The residual bound is 10⁻⁸ mm plus 10⁻¹² times the sum of absolute expected components. The checker also reconstructs absolute momentum at both ends of the solve using the assembly tensor. `Inertia.compoundWork` proves the corresponding rotational work identity for any symmetric tensor at a fixed orientation.

Without geometry evidence these checks assume that the recorded point is a real contact and that the observation includes all relevant impulses. They cannot independently establish surface intersection or rule out a skipped collision. See the [tests](../tests/compound.test.ts) for rotated arms, deterministic replay and deliberately altered evidence.

### Verify rotation reactions

Use `balances: "inertia"` for a native contact involving a body with `rotationAxis`. The following example uses [Twin impact](../examples/twin-impact.json) with the beam free to spin only around world X. It creates a temporary project, checks the first impact and replays the recorded scene against the packet digest.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  scene="$AGENTIC3D_HOME/beam.json"
  result="$AGENTIC3D_HOME/result.json"
  node -e "const s=require('./examples/twin-impact.json');s.physics.bodies.bridge.rotationAxis='x';console.log(JSON.stringify(s))" > "$scene"
  npm run -s open -- "$scene" > /dev/null
  npm run -s x simulate '{"steps":12,"stride":12,"certificate":{"tick":12,"balances":"inertia","geometry":true,"check":true}}' > "$result"
  npm run -s physics:check -- "$(node -p "require('$result').certificate.observations")" "$(node -p "require('$result').certificate.sha256")" "$scene"
)
```

Expect two contact points, three inertia checks and one reaction check. The two Y impulses on the beam are 27 and 5.4 kg·mm/s at X offsets +3 and −3 mm. Their combined angular impulse is +64.8 kg·mm²/s about Z. The world constraint absorbs it, so the recorded reaction is approximately `[0,0,-64.8]`.

Version 21 balance packets include `rotationAxis` and `reactionKgMm2S` on constrained endpoints. The vector is the net world angular impulse per body and solver subdivision, repeated at every participating point. Count it once per root, including for a compound. The recorder infers it from the angular momentum change minus all signed contact moments on locked axes. It is an impulse over the solve, so it carries no duration or peak force measurement.

[RotationReaction.lean](lean/RotationReaction.lean) independently sums the recorded loads through [Balance.lean](lean/Balance.lean). It requires zero spin on forbidden axes before and after contact and exactly zero reaction on any free axis. The `noWork` theorem proves orthogonality for every allowed spin and supported reaction. The balance check subtracts the reaction from the angular momentum change and keeps the original energy check. Residual tolerances are the same as for [unconstrained balances](#body-and-group-balances).

With `balances: true` the checker trusts recorded momenta. With `"inertia"` it also reconstructs momentum from collider data. In both modes the reaction is inferred. A verified packet establishes consistency with the recorded constraint and loads. Supply the original scene and digest for replay to check that the authored axis and measurements match. The [carrier checker](#verify-a-constrained-brush) also handles world rotation constraints. For jointed bodies, use the [joint reaction checker](#verify-rotation-constrained-joints).

### Verify contact geometry

Request version 20 for selected native rigid impacts. Run from the studio directory with Lean installed.

```sh
(
  export AGENTIC3D_HOME=$(mktemp -d)
  npm run -s open -- examples/twin-impact.json
  npm run -s x simulate '{"steps":14,"stride":14,"profile":true,"certificate":{"tick":12,"geometry":true,"balances":"inertia","materials":true,"check":true}}'
)
```

Expect two `geometryChecks`. Replay offline with `npm run -s physics:check -- <observations> <sha256>` using the paths and digest from the certificate. A geometry failure reports `failedCheck` as `geometry` and a zero-based `failedSample`.

The recorder saves each part's pose and dimensions before position correction. Alternating projections propose a common point. [Lean](lean/ContactGeometry.lean) checks membership in both primitives within 2e-8 mm per extent or radius, the normal, the opposing surface projections against the reported depth within 1e-7 mm and the contact lever arms. With `"balances":"inertia"` the dynamic parts also tie back to the mass model. With `"sweeps":true` the sphere sweep must agree with the contact geometry.

The directional separation theorem is conditional on the support bounds. The check cannot establish minimum penetration, trajectory correctness or the absence of omitted contacts. Approximate cylinder surfaces, speculative support across a small gap or an unsuccessful witness search may prevent certification. See [valid and altered examples](../tests/contact-geometry.test.ts).

## Joint impulse balances

Run the following from the studio with Lean available. The command selects the native backend in memory. It advances the physics world without game inputs and captures the requested tick, including internal subdivisions. Use a new output directory. The source scene stays unchanged.

```sh
out="$(mktemp -d)/dial"
npm run -s physics:joints -- examples/dial-catch.json 60 "$out" > "$out.json"
digest=$(node -p "require(process.argv[1]).sha256" "$out.json")
npm run -s physics:joints -- --replay "$out/observations.json" "$digest" examples/dial-catch.json
```

The first run writes `observations.json` and `Observed.lean`. Replay checks the supplied digest and generates fresh Lean from the local specification. Supplying the scene also requires a byte-identical rerun. Omit the scene to check a previously pinned packet offline. A digest taken from the same untrusted packet cannot establish provenance. The CLI accepts ticks 1 through 10000 and up to 1 MiB of observations.

For live control use `openPhysics(frame, {onJointSolve: sample => samples.push(sample)})` with a native joint scene. Each callback holds the active mounts and their dynamic endpoints around one coupled velocity solve. Keep the desired samples and call `await verifyJointSolves(samples)` to run Lean or `await jointSource(samples)` to generate the file. The SDK accepts 1 through 512 solves per call. The checker reports zero-based `failedSample` and `failedEndpoint`. The latter indexes the joints for a `joint`, `jointSetup`, `jointGeometry`, `jointInertia` or `jointControl` failure or the dynamic bodies for a `jointBody` failure.

[Joint.lean](lean/Joint.lean) reconstructs the linear momentum change from mass and velocity change. It reconstructs the angular change from orientation, inertia and spin change. For compound bodies the supplied inertia tensor must agree with the density-weighted volumes and part poses. For each dynamic body the checker sums every incident joint's linear impulse, its moment about the center and its pure angular impulse, plus the reported contact loads. The same reaction appears with opposite signs on the two ends. A sliding mount uses the second mount's world point for both arms because the free axis rotates with the first body. Momentum checks use the [inertia tolerance](lean/Inertia.lean).

A ball joint must transmit zero pure angular impulse within 10⁻⁸ kg mm²/s. A hinge's axial angular impulse or a slider's axial linear impulse must equal motor plus stop impulse within 10⁻⁸ in the corresponding units. The drive also obeys the [motor effort bound](#motor-work). [Regression tests](../tests/joint-audit.test.ts) corrupt spin, drive, lever arms, contact loads and stop impulses.

### Replay joint controls from a game

Use `jointCertificate` with `trace_game` for player inputs and game rules, or with `simulate` for a physics-only run. The scene must have active native joints. The following runs in an isolated workspace and captures the two ticks around the Dial Catch action.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  node -e 'const d=require("./examples/dial-catch.json"); d.physics.backend="native"; console.log(JSON.stringify(d))' > "$AGENTIC3D_HOME/dial.json"
  npm run -s open -- "$AGENTIC3D_HOME/dial.json" > /dev/null
  node -p "JSON.stringify({...require('./examples/replays/dial-catch.json'),stride:250,jointCertificate:{tick:162,throughTick:163,check:true}})" |
    npm run -s x trace_game - > "$AGENTIC3D_HOME/trace.json"
  node -p 'JSON.stringify((({packetId,sha256,leanSha256})=>({packetId,sha256,leanSha256}))(require(process.argv[1]).jointCertificate))' "$AGENTIC3D_HOME/trace.json" |
    npm run -s x verify_joints -
  joint_field() { node -p 'require(process.argv[1]).jointCertificate[process.argv[2]]' "$AGENTIC3D_HOME/trace.json" "$1"; }
  npm run -s physics:joints -- --replay "$(joint_field observations)" "$(joint_field sha256)" "$(joint_field scene)"
)
```

The SDK, CLI and MCP expose the same command. Keep the handles from a trusted capture. Verification uses the saved effective scene, even after a project restore or a temporary backend override. It leaves history and evidence files untouched.

```ts
const { packetId, sha256, leanSha256 } = trace.jointCertificate
const verdict = await studio.call('verify_joints', { packetId, sha256, leanSha256 })
if (!verdict.sceneReplayed || verdict.status !== 'verified') throw Error('Unverified joint motion')
```

The observation digest pins the scene digest and recorded inputs. The optional `leanSha256` pins the generated equations and local Lean specifications. The verifier regenerates the source and ignores the archived `Observed.lean`. Use `check:false` to require exact replay without running Lean. This returns `sceneReplayed:true` and `status:"unchecked"`. A mismatch fails the command before Lean runs and identifies the first differing solve and its tick and substep when available. The portable `physics:joints -- --replay` command in the example also works outside the original workspace.

The action fires after tick 162. The slider target changes from 0 to 20 mm for tick 163. The [regression test](../tests/joint-packet.test.ts) checks all eight solves despite the sparse pose samples. A physics-only run keeps the target at zero.

- `tick` starts at 1. `throughTick` is inclusive and defaults to `tick`. Each configured substep must have at least one active joint solve. Early termination before the end of the range, missing substeps, more than 512 solves or over 1 MiB of observations fail the request.
- The result gives paths to the effective scene, observations and generated Lean file. By default the status is `unchecked`. Set `check:true` to run Lean. A rejected solve includes its one-based `failedTick` and `failedSubstep` when the failing sample is known.
- Version 15 adds [free drift checks](#joint-free-drift) for dynamic endpoints and retains the starting snapshot for later windows.
- Version 14 saves the starting center and orientation of each active joint endpoint for windows beginning after tick 1.
- Version 13 adds [body motion limits](#joint-body-motion-limits) with optional pose checks.
- Versions 11 and 12 add [interval coverage](#joint-interval-coverage) to the version 7 and version 10 equations respectively.
- Version 10 checks limited hinge travel from the relative mount rotation and checks the sign of near-wrap coordinates.
- Version 9 measures distance to a limited slider’s permitted segment using the two recorded mounts.
- Version 8 adds [pose limits](#joint-pose-limits) when requested.
- Version 7 adds the optional [exponential motor proposal](#verify-exponential-joint-controls). Versions 1–6 reject proposals.
- Version 6 records the tick and substep of each solve and, for games, the input prefix through the final selected tick. Multiple internal subdivisions may share a timestamp. The checker reads versions 1–5 as single physics ticks. Keep the solver revision with archived evidence. For example, the original v1 Dial Catch packet still passes Lean offline, but its tick 60 orientations differ from the current solver and strict scene replay rejects it.
- Lean checks the recorded joint equations. Supply the exported scene during replay to additionally check the correspondence with the input sequence, game rules and solve order. Only that rerun sets `sceneReplayed:true`. Neither check proves the entire trajectory or validates the physical model against measurements.

### Joint interval coverage

Each recorded substep has a grid of `divisions` equal intervals chosen by motor refinement and continuous collision detection. A contact can further split an interval. Each clock entry identifies its one-based `subdivision` and its `end` in grid units. For example, the [entry impact test](../tests/joint-packet.test.ts) divides a substep in two and observes ends near 0.68, 1 and 2. The first solve spans 34% of the substep.

The packet reader requires consecutive subdivisions, strictly increasing ends, every integer grid boundary and a final end equal to the grid size. Each solve starts at the preceding end or zero. Its recorded duration in seconds must exactly match the native binary64 evaluation of `tickSeconds / substeps / divisions * (end - start)`. [JointClock.lean](lean/JointClock.lean) independently compares the scaled integer products for each duration with a relative tolerance of 10⁻¹⁵ for roundoff. The reader enforces ordering and coverage. Lean checks individual interval equations. Reports include `intervalChecks` and identify `failedSubdivision` for localized Lean failures.

Older packets can omit the last solve of a subdivided step and still satisfy their local equations. The [motor regression](../tests/motor-resolution.test.ts) exercises this deletion. For all versions, replay against the pinned scene to establish the actual grid and collision splits. A self-consistent recording alone cannot establish which splits the solver should have taken or continuity of body motion between solves.

### Verify exponential joint controls

Run from the studio directory with Lean 4.24.0 available. The replay requires a byte-identical recording for the supplied scene.

```sh
set -e
work="$(mktemp -d)"
node -e 'const s=require("./examples/return-trip.json");s.physics.joints.shuttle.motor.predictTravel="exponential";console.log(JSON.stringify(s))' > "$work/drive.json"
npm run -s physics:joints -- "$work/drive.json" 1 "$work/proof" > "$work/result.json"
digest=$(node -p "require(process.argv[1]).sha256" "$work/result.json")
npm run -s physics:joints -- --replay "$work/proof/observations.json" "$digest" "$work/drive.json"
```

For an exponential velocity motor, version 7 records `control.exponential` on the final velocity iteration. The fields are the projected external acceleration (`load`), durations spent at the initial and final effort limits (`leading`, `trailing`), proposed speed change from the motor (`impulse`) and its contribution to mean speed (`drift`). The separate reaction fields `drive` and `limit` use physical impulse units. For [sustained contacts](../docs/PHYSICS.md#drive-a-body-against-a-sustained-contact), `load` includes the projected contact impulse divided by the interval duration. The checker assumes this combined load. It checks endpoint momentum with recorded contact impulses separately. Replay with the scene to reproduce contact selection and projection.

[ExponentialControl.lean](lean/ExponentialControl.lean) reconstructs final axial speed from the two endpoint motions. Subtracting the recorded drive and stop impulses times effective inverse mass leaves the velocity including other joints and contacts. Removing the load kick gives the initial speed for this scalar solve. Lean checks the proposed speed and mean drift with the [series calculation](#exponential-motor-observations). With no stop impulse the proposed final speed must match the observed speed. At an active stop Lean checks the trial direction, the clamped controller at the boundary and the unilateral stop equation. The series argument d × free duration must be at most 4. The checker halves arguments above 1 and combines equal segments up to twice. Increase substeps or use `motorStepLimit` for larger arguments.

The [guided cargo test](../tests/exponential-joint.test.ts) checks a 1 kg carriage pushing a 2 kg sphere from rest. Lean rejects a changed proposed drift or contact impulse. This check assumes the recorded projected load and contact impulses. Scene replay checks their reproducibility. It does not certify contact discovery, actual pose drift or the continuous solution. See the [timestep comparison](../docs/PHYSICS-BENCHMARK.md#guided-payload).

### Verify rotation-constrained joints

Version 5 adds `rotationAxis` and `reactionKgMm2S` on constrained dynamic endpoints. `reactionChecks` counts those endpoints across the captured velocity solves. The reaction is the inferred world angular impulse left after subtracting contact moments and all signed joint moments from the angular momentum change. A joint couple acts in opposite directions on its endpoints. The world reaction belongs to a single body.

[ConstrainedJoint.lean](lean/ConstrainedJoint.lean) checks that both spins obey the body's world constraint and the reaction vanishes along any free axis. [Orthogonality](lean/RotationReaction.lean) gives zero constraint work. The checker then includes this reaction in the [joint impulse balance](#joint-impulse-balances). The recorded contact loads remain inputs to this check. Use the original scene and digest to reproduce the observed axis and loads.

The [effective inertia calculation](#effective-joint-inertia) still minimizes kinetic energy at unit joint speed. For an anchored endpoint the checker first tests whether the required spin is available. For two dynamic endpoints with at least one constrained, it splits relative spin between the permitted world directions. The common spin then has at most one free component. If that component exists, the checker evaluates the energy at scalar offsets 0, +1 and −1 and computes the quadratic minimum with integer products. The `scalarMinimum` theorem gives the completed-square identity. This calculation is independent of the solver's row projections.

To reproduce the offset hinge example from `studio`, run

```sh
(
  set -e
  out="$(mktemp -d)"
  node > "$out/beam.json" <<'JS'
const scene = require(process.cwd() + '/examples/counterweight.json')
scene.physics.bodies.beam.rotationAxis = 'y'
scene.physics.joints = {
  pivot: {
    a: 'hook', b: 'beam', type: 'hinge', anchorA: [0, 1, -8], axis: [0, 1, 0],
    limits: [-0.8, 0.8], motor: { velocity: 1, damping: 30, maxEffort: 200 }
  }
}
console.log(JSON.stringify(scene, null, 2))
JS
  npm run -s physics:joints -- "$out/beam.json" 60 "$out/proof" > "$out/verdict.json"
  digest=$(node -p "require(process.argv[1]).sha256" "$out/verdict.json")
  npm run -s physics:joints -- --replay "$out/proof/observations.json" "$digest" "$out/beam.json"
)
```

The beam can spin around Y. The measured angular reaction at tick 60 was approximately [−0.85445, 0, 0.01872] kg·mm²/s. Expect one reaction check, one inertia check, one control check and `sceneReplayed: true`. The certificate covers the recorded velocity solve. It does not prove the preceding position correction, long-term trajectory or uniqueness of the load distribution.

### Initial joint placement

Version 4 adds one `jointSetup` check per active connection. [JointSetup.lean](lean/JointSetup.lean) checks A’s local offset against the authored anchor. It reconstructs both initial world points as origin + rotation applied to (local center of mass + offset). They must coincide within 10⁻⁸ mm. Initial world frame orientations must agree up to quaternion sign with relative imaginary norm at most 10⁻⁸. The local X direction must have positive dot product with the requested axis and sine error at most 10⁻¹⁰. Fixed and ball mounts use local X by convention. Common roll around the axis is unconstrained.

The CLI reports `setupChecks`. [Tests](../tests/joint-audit.test.ts) shift both anchors and arms together at rest, reverse the axis and cover axes close to negative X. The packet takes evaluated root placements, fitted primitive centers and joint configuration as inputs. For dynamic compounds the encoder requires the local center of each joint placement to equal the assembly center exactly. Lean then checks that center from the density-weighted part volumes in `Mechanical.validAssembly`. The encoder also rejects a child collider claimed by another assembly or used as an independent joint endpoint. These checks apply within a solve. Scene replay checks the link to the scene file. Lean does not evaluate the scene graph or prove the integration history.

### Joint pose limits

For a native Weighted Rotor run, request `{"steps":5,"jointCertificate":{"tick":5,"check":true,"poseLimits":{"maxLinearMm":1e-7,"maxAngularRad":1e-7}}}` with `simulate`. Both limits must be finite and nonnegative. The four solves each contain three joints, giving 12 `poseChecks`. Check the status separately. Each joint contributes a linear and an angular predicate. Failures report `jointLinear` or `jointAngular` with the joint name and solve timestamp. The SDK also accepts these limits as the second argument to `verifyJointSolves`.

For a limited slider, [SliderPose.lean](lean/SliderPose.lean) measures the distance from the second anchor to the permitted segment through the first anchor. Inside the stops it checks perpendicular distance. Beyond a stop it checks distance to the nearest endpoint, combining transverse displacement and excess travel. Signed comparisons account for the axis length without rounding a square root. The kernel checks the projection identity for rational line parameters and the endpoint expansion given an integer axis length. The interpretation of the signed comparisons for arbitrary real lengths is outside those two proofs.

Version 8 used the reported slider coordinate to measure excess travel. An independent [geometry check](#joint-geometry) allows 10⁻⁸ mm of coordinate error. That can mask smaller stop violations. The [regression test](../tests/joint-pose.test.ts) shifts an anchor by 2⁻²⁸ mm while keeping reported travel at zero. Version 8 accepts a 10⁻¹⁰ mm limit and version 9 rejects it. Review older recordings to apply the new check.

[JointPose.lean](lean/JointPose.lean) measures perpendicular separation for unlimited sliders and full anchor separation for other joints. Ball joints allow any rotation. Hinges discard local X twist and measure swing. Versions 8 and 9 use the reported hinge angle to estimate excess travel. Fixed and slider joints use the full relative rotation.

[HingePose.lean](lean/HingePose.lean) reconstructs the relative quaternion and projects it onto the local X twist plane. The sign of x·w selects the lower or upper stop. At w = 0 a nonsingular twist uses +π. For twists beyond a quarter turn the reported coordinate must agree with this branch. This closes a gap where a pose near −π and a reported +π could pass the earlier half-angle alignment check even with travel limited to [0, π].

The verifier compares the projected direction with the stop’s half-angle direction using the same integer series as the [geometry check](#joint-geometry). It treats binary64 π as an exact half turn. Outside the stop the cross product divided by the dot product gives a half-angle tangent for excess twist. The squared angular test combines the swing and excess proxies in quadrature. The kernel verifies the squared norm identity for the two direction products. The interpretation in radians still depends on the series approximation. A zero remaining allowance can reject a pose at a rounded boundary.

Lean compares squared quantities by integer cross multiplication. The angular proxy is 2 tan(θ/2), which can reject a rotation close to the requested limit even if its angle in radians would pass. A singular half-turn fails the constrained rotation check. The trigonometric interpretation is outside the kernel proof. The bounds cover sampled poses at velocity solves only. Motion between samples and subsequent position corrections remain outside the certificate.

### Joint body motion limits

Request `{"steps":5,"jointCertificate":{"tick":1,"throughTick":5,"check":true,"motionLimits":{"maxLinearMmS":1000,"maxAngularRadS":100}}}` on the native Weighted Rotor. The two nonnegative limits apply to all bodies participating in active joints, including driven and fixed supports. A shared endpoint counts once per interval. Use a window with the same set of body names throughout. Split the window at a change of active endpoints.

Starting at tick 1 checks the first solve against the recorded initial placements, including the rotated center offset. For windows starting after tick 1, versions 14 and 15 save `startPoses` before the first selected integration step. This covers a window containing just one solve. The reader requires one entry per active endpoint. When motion limits are requested, Lean checks the starting quaternion norm and measures the first interval from those saved centers and orientations. Scene replay independently reproduces the starting snapshot.

For example, run `simulate` on Weighted Rotor with `{"steps":5,"jointCertificate":{"tick":5,"motionLimits":{"maxLinearMmS":1000,"maxAngularRadS":100},"check":true}}`. Four bodies across four solves give 16 body intervals. A pre-version-14 recording of the same window lacks the starting snapshot, so motion review uses the first solve as a baseline and checks only 12 intervals. Such later windows need at least two solves. The report gives the zero-based `firstMotionSolve` and the number of body intervals in `motionChecks`. A rejection can identify `failedBody`, tick, substep and subdivision.

[JointMotion.lean](lean/JointMotion.lean) compares center displacement with the linear limit times interval duration. The shortest turn uses the relative quaternion and the integer half-angle series from the geometry checks. A permitted turn of π or more covers every endpoint orientation. The angular interpretation shares the series approximation limits below. These checks bound net displacement and turn. They cannot exclude a full revolution or an excursion and return between observations, establish instantaneous speed or prove the equations of motion. Use exact replay to check the observations against the authored scene.

The [motor regression](../tests/joint-motion.test.ts) translates both endpoints 1,000 mm for one solve. The joint still has the same internal geometry. Motion verification rejects the displacement at the second subdivision.

### Joint free drift

Version 15 records the velocity, acceleration and rotation vector in radians per second used for each dynamic joint body during integration. The `drift` arrays follow solve order and each solve’s dynamic body order. The recorder samples after motor prediction and before position correction. For a tumbling body it records the midpoint angular velocity used to advance orientation. A full revolution can return to the original orientation while exceeding an angular speed limit.

With `motionLimits`, [JointDrift.lean](lean/JointDrift.lean) checks the following predicates in addition to the endpoint comparisons.

- `jointSpeed` bounds the norms of v and v + h a. The `speedThroughout` theorem proves the squared norm bound at every rational interpolation fraction between these velocities. This covers the constant-acceleration free drift model.
- `jointSpin` bounds the angular velocity vector used for that rotation, including turns beyond π. The norm comparison uses integer products.

The report gives one `driftChecks` entry per dynamic body interval. The limits apply to the recorded integration phase. Fixed and driven supports retain their endpoint checks. Contact impulses, constraint corrections and the accuracy of the integrator relative to physical motion remain outside this proof. Scene replay is necessary to reproduce the supplied velocities and accelerations.

The [regression tests](../tests/joint-motion.test.ts) exercise a 188.5 rad/s full turn and a 600 mm/s slider that reverses and returns to its origin within one tick. Endpoint checks alone accept both at limits of 1 rad/s and 1 mm/s. The drift checks reject both.

### Joint correction limits

For version 15 recordings, add a per-interval correction budget to the speed limits. For example, open the weighted rotor in a fresh project and check tick 5.

```sh
npm run -s open -- examples/weighted-rotor.json
npm run -s x simulate '{"steps":5,"jointCertificate":{"tick":5,"check":true,"motionLimits":{"maxLinearMmS":1000,"maxAngularRadS":100,"correction":{"maxLinearMm":0.01,"maxAngularRad":0.001}}}}'
```

[JointCorrection.lean](lean/JointCorrection.lean) compares each dynamic body's solved pose with the pose predicted from the preceding center and orientation. A 1 mm shift of an entire assembly can preserve joint alignment and stay within the speed limit while exceeding this budget.

- `jointPositionCorrection` bounds the distance in millimeters from the center predicted by x + hv + h²a/2.
- `jointRotationCorrection` bounds the shortest angle in radians from the orientation predicted by applying the recorded world spin for h seconds. Lean checks the integer square root witness for the spin magnitude. The angular check uses a fixed-point series and range reduction with a binary64 approximation to π. The proof covers that approximation. Rounding and range reduction can matter near the threshold or for many revolutions.

`correctionChecks` counts dynamic body intervals with both bounds requested. With drift and motion limits, `peakCorrectionMm` and `peakCorrectionRad` give independent floating-point estimates, including the body, zero-based solve index, tick, substep and subdivision. These diagnostics are available with `check: false`. Use `verify_joints` with checking enabled for scene replay and Lean verification.

The residual includes any pose resets between samples and numerical integration differences. Opposing corrections may cancel. These checks cannot isolate individual impulses or establish physical accuracy.

### Review saved joint observations

Use `review_joints` through the CLI, MCP or SDK to try another pair of limits on the same observations. It accepts native recording versions 6–15, checks the supplied observation digest and the saved scene digest, and exports a separate packet. Provide `poseLimits`, `motionLimits` or both. Each supplied pair replaces its prior values and omitted pairs are retained. Motion review needs timed evidence (version 11 or newer). Version 15 retains the drift observations. Versions 14 and 15 retain any starting snapshot during review. Earlier timed recordings produce version 13 for motion or version 12 for pose-only review. Untimed recordings produce version 10. Keep the original packet to reproduce its verdict. The returned `manifest` points to a JSON comparison of packet IDs, observation digests, versions and limits.

```ts
const { packetId, sha256 } = trace.jointCertificate
const { certificate, review } = await studio.call('review_joints', {
  packetId,
  sha256,
  poseLimits: { maxLinearMm: 0.02, maxAngularRad: 0.001 },
})
console.log(review, certificate.status)
if (certificate.status === 'rejected') {
  console.log(certificate.failedJoint, certificate.failedTick, certificate.failedSubstep)
}
```

Review runs Lean by default and reports `sceneReplayed:false`. With `check:false` it only exports an unchecked candidate. To reproduce the observations from the scene, pass the **candidate’s** packet ID and both digests to `verify_joints`. Exact replay can succeed even when a tighter tolerance fails. The [conflicting supports test](../tests/joint-pose.test.ts) accepts a 1 mm limit and rejects 0.02 mm on the same samples.

### Joint geometry

Version 3 records each endpoint’s center of mass, orientation, local offset and local frame. The encoder requires repeated appearances of a body to agree on its pose and uses the same orientation as the dynamic momentum check. [JointGeometry.lean](lean/JointGeometry.lean) checks the unit quaternions and rotates the offsets and local X axis independently. For sliders it derives both reaction arms from the second anchor and projects the anchor separation onto the axis. Arm and travel tolerances are 10⁻⁸ mm. Axis tolerance is 10⁻⁸ in vector norm. The CLI counts one `geometryChecks` entry per joint per solve.

For a hinge the verifier compares the twist of the relative mount rotation with the reported angle in [−π, π]. The normalized half-angle cross product must be within 10⁻⁹ of zero. Either quaternion sign is valid. A twist projection shorter than 10⁻⁶ fails because the angle becomes ill-conditioned. The kernel evaluates integer Taylor polynomials at the half-angle. This verifies a numerical predicate. The Taylor error bound and agreement with the runtime’s atan2 have no formal proof here.

Version 3 assumes the supplied local offsets, frames and instantaneous poses. Version 4 checks the local mounts against the starting placements. Use scene replay to compare them with a fresh run. Versions 1 and 2 contain no mount samples and retain their previous checks.

### Effective joint inertia

For each active hinge and slider in a version 2 or 3 packet, [JointInertia.lean](lean/JointInertia.lean) checks the solver’s effective inverse mass against an independent calculation. It uses the same body samples as the momentum checks. The CLI reports `inertiaChecks`. Existing version 2 observations contain all required inputs, so they can be checked offline. The proof source digest changes with the added checks. Version 1 has no inverse mass data and retains its original proof format.

The check asks how much kinetic energy the two bodies need to move along the permitted axis at unit speed. Twice the minimum is the slider’s effective mass in kg or the hinge’s effective moment of inertia in kg mm². A fixed or prescribed endpoint contributes no velocity change. For one dynamic endpoint, the hinge calculation includes the parallel-axis term and the slider calculation gives the moving mass.

For two dynamic endpoints, write v for the relative mount velocity and u for the relative angular velocity. The slider sets v to the unit axis and u to zero. The hinge interchanges these. Let rA and rB be the world lever arms from the two centers of mass, w the angular velocity of A, and μ the reduced mass. Eliminating common translation leaves the following expression for twice the energy.

```text
w·IA w + (w + u)·IB (w + u) + μ |v − u × rB + w × (rA − rB)|²
```

The checker minimizes this quadratic over the three components of w. It checks matrix symmetry and the three leading principal minors before comparing the reciprocal with a relative tolerance of 10⁻⁹. It uses integer products throughout. The kernel theorems `Joint.eliminate`, `Joint.completeSquare` and `Joint.nonnegative` establish the adjugate identity, the stationary cost difference and the sign of the remaining quadratic. This is a local response for one joint with the other impulses held fixed. It does not give the effective mass of a whole mechanism after all joints and contacts react.

The [regressions](../tests/joint-audit.test.ts) cover both endpoint orders, a rotated asymmetric compound, two free bodies and a long arm. Changing the reported inverse mass by 0.1% fails even when the motor, limit and momentum changes are all zero.

### Motor commands and travel stops

Version 2 adds one `jointControl` check per active hinge or slider. The CLI reports the number as `controlChecks`. Version 1 packets retain their momentum checks with zero control checks. Replaying an old packet against a scene can fail if the solver update changed its motion. Use the digest alone to check the original observations offline.

[Control.lean](lean/Control.lean) reconstructs the relative axial speed v from final body velocities and spins, including the velocity of an offset slider mount. In speed units, a motor requests the following change over an interval h.

- A velocity command requests h d (target − v) with damping d.
- A position command requests h [k (target − coordinate − h v) − d v] with stiffness k.

Lean clamps the request to ±h times maximum effort times effective inverse mass. The observed motor impulse times inverse mass must agree within 10⁻⁸ plus 10⁻¹² times its magnitude. For a hinge, inverse mass here means the effective inverse moment of inertia. The stop check bounds h v by the remaining travel with a tolerance of 10⁻⁸ mm or radians. A positive stop impulse requires the lower boundary and a negative one requires the upper boundary. If a coordinate already exceeds its limit the permitted outward displacement is zero. Tests include a false motor and stop pair that preserves the net impulse.

`Joint.unique` proves uniqueness of the final speed and stop response for a single ideal rational coordinate given a fixed free speed, gain, bias, cap and permitted speed interval, with nonnegative gain and cap. It does not establish existence, convergence of a coupled system or exact equality for floating-point observations.

The checks cover the final velocity solve. They assume the supplied bodies, poses, local mount definitions, support motion, controller settings, contact totals and active connections. They cannot establish uniqueness of individual reactions in a closed loop, completeness of contacts or integration and position projection outside that solve. A coupled solve with insufficient iterations may fail the final-speed test.

## Exponential motor observations

Run the focused check from the studio directory with Lean 4.24.0 installed.

```sh
TEST_LEAN=1 node --import tsx --test tests/velocity-drive-proof.test.ts
```

The [generator](velocity-drive.ts) runs one native interval at 30 Hz for each of seven isolated sliders and one hinge. It reads the joint coordinate and speed before and after the interval and the reported motor impulse. The sliders cover free acceleration, opposing load, stationary balance, sustained effort, release from the cap and both directions of a transition through two caps. The hinge starts at −2 rad/s and reverses. Its effective mass is the box's axial moment of inertia.

[VelocityDrive.lean](lean/VelocityDrive.lean) receives the binary64 observations as integers with a common denominator of at least 2⁶⁴. It checks impulse balance including the applied load and bounds impulse by maximum effort times duration. For a capped segment, it reconstructs the speed at the switch from the constant acceleration and checks the signed demand there. For a fully capped interval it checks both endpoints against the same cap.

For the remaining duration h with damping d, the checker requires 0 ≤ z = dh ≤ 1. It independently computes speed change and displacement using the first 19 terms of the series Σ (−z)ᵏ/(k+1)! and Σ (−z)ᵏ/(k+2)!. For starting speed u and acceleration A, the predictions are A h times the first sum and u h + A h² times the second sum. The checker uses fixed-point integer divisions and an absolute tolerance of 10⁻¹⁰ in the corresponding units. The production integrator uses exponential and logarithmic functions. Lean checks the supplied switch durations against the dynamics.

The kernel checks eight observed cases and twelve rejections. Changes include travel, impulse, a speed and impulse changed together to preserve momentum, the two switch durations and damping. These are finite checks against an independent approximation. They assume the supplied mass, load and drive parameters. They do not prove a universal series error bound, contacts, coupled joint reactions or complete game replays. The general joint control certificate still requires implicit integration.

## Motor work

[Motor.lean](lean/Motor.lean) proves the midpoint work identity for a single constant-inertia coordinate given its impulse balance. The [generator](energy.ts) sets the native Dial Catch slider target to 20 mm before the first tick and records four motor observations over two substeps. Lean checks each signed work value to 10⁻¹⁵ J and bounds the absolute impulse by effort times duration with 10⁻¹² relative slack. Each observation has two negative controls. One alters only the work. The other doubles the permitted impulse and recomputes consistent work so the effort check must catch the change.

The combined generator also checks a native slider held between its stops by a −1.92 N load. `Motor.holds` checks the signed motor impulse against force times duration within 10⁻¹⁰ kg mm/s. It checks displacement and endpoint speeds within 10⁻¹⁰ in mm and mm/s and work within 10⁻¹⁵ J. The kernel rejects a changed force, changed displacement and an intermediate speed paired with the work computed from that speed. The last case catches the previous reporting error even though its midpoint arithmetic was internally consistent.

This checks reported observations. It assumes the supplied speeds, effort cap, time and impulse. It does not derive the joint constraint forces from body states, prove the controller selected the correct impulse or certify a complete replay. The [replay experiment](../docs/PHYSICS-COVERAGE.md#reproduce-motor-work) measures coupled behavior separately.

## Energy bounds

The generated Lean file includes three rational identities and implications from [Strand.lean](lean/Strand.lean).

- `Energy.projection` gives the change in potential along one coordinate as (kx − f)d + kd²/2 for displacement x relative to rest, correction d, stiffness k and constant force f. Sum over coordinates for isotropic springs with stationary targets during correction.
- `Energy.passive` bounds total mechanical energy when the kinetic loss covers the potential increase.
- `Energy.compose` adds two consecutive residual bounds with signed external work and a shared intermediate energy.

These are conditional statements. An impulse can remove kinetic energy while a position correction adds more spring energy than was removed. The [runtime monitor](../docs/PHYSICS.md#mechanical-energy) measures that failure mode with floating-point arithmetic. The proofs do not establish that every solver step satisfies the premises, bound numerical roundoff or validate the material model. The stationary overlap regression deliberately violates the budget to check detection.

[Energy checks](energy.ts) replay the coasting brush on both backends and certify all eight substeps of tick 12 on each. Lean recomputes the difference of the two sums of energy components less accumulated work and inputs. It uses exact binary64 values encoded as integers with a shared power-of-two denominator. The check requires a strict gain below 10⁻⁹ J. Two negative controls increase only the reported fiber spring term while leaving the reported total and residual untouched. The kernel rejects both modified balances. This checks arithmetic on the supplied observations. [Mechanical.lean](lean/Mechanical.lean) separately reconstructs both endpoints of substep 2 from raw body motion and all 384 mobile node positions, previous positions and rest targets. Each component must agree within 10⁻¹⁵ J. A fifth observation uses nonzero gravity, spinning sphere and cylinder colliders and 18 mobile nodes. Three negative controls per observation swap components to preserve their sum. All 15 swaps must fail the reconstruction.

The arithmetic uses binary64 observations encoded as exact integers over a common denominator, including the binary approximation of π. The rigid term uses translational energy and half the dot product of angular momentum and spin. Node speed comes from displacement divided by the substep duration. The restoring term uses mass times squared angular frequency. The checker trusts the supplied masses, dimensions, gravity, frequency, time step and raw state. It does not reconstruct external work or intermediate motion between observations. Version 6 adds [rigid spring energy](#verify-spring-energy).

## Verify a mechanical snapshot

Run this from the studio directory with Lean available. It uses a temporary workspace.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module <<'JS' > "$AGENTIC3D_HOME/pads.json"
import { coastingBrush } from './examples/paired-brush.ts'
const scene = coastingBrush('native', 1e-6)
scene.physics.substeps = 8
console.log(JSON.stringify(scene))
JS
  npm run -s open -- "$AGENTIC3D_HOME/pads.json" > /dev/null
  npm run -s x simulate '{"steps":15,"stride":15,"certificate":{"tick":12,"substep":2,"mechanical":true,"check":true}}'
)
```

The version 5 packet contains the selected backend, substep duration in seconds, gravity in mm/s², dynamic collider dimensions and motion, node masses and frequencies, world positions and measured energy components. It includes dynamic prefab bodies. The example checks two moving pads and 384 mobile nodes. Replace `native` with `rapier` to run the same inspection on Rapier.

Omit `check` to export without Lean. Use the returned observations path and a trusted digest to check the packet separately.

```sh
npm run -s physics:check -- /path/to/observations.json EXPECTED_SHA256
```

The checker regenerates Lean statements using local definitions. A verified result establishes component agreement at one sampled instant within an absolute tolerance of one femtojoule. Large energies can exceed that tolerance through rounding alone. The result assumes correct raw inputs and complete observations. It cannot establish the origin of a file or detect consistently falsified inputs. To examine work or dissipation over time, use the [energy balance](#energy-bounds).

Limits are 64 dynamic solids, 32 dynamic layers and 512 mobile nodes total, with at least one dynamic solid or layer. Cloth, driven supports and animated roots are unsupported. Dynamic layers require physical node mass. Contact and carrier filters use separate requests.

### Compound mass and spring transfer

The [counterweight](../examples/counterweight.json) hangs a beam, a wheel and a ball from an off-center spring. Run this from the studio directory to verify a snapshot between output frames.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/counterweight.json > /dev/null
  npm run -s x simulate '{"steps":120,"stride":120,"energy":true,"certificate":{"tick":60,"mechanical":true,"check":true}}'
)
```

Version 18 records 2–64 fitted primitives per moving compound, including the root. Dimensions and centers use scaled millimeters in each primitive's axes and the root frame respectively. Orientations are relative to the root. The inertia array holds three consecutive columns in kg mm².

[Mechanical.lean](lean/Mechanical.lean) independently computes each volume using the recorded binary64 value of π. Each part receives a share of the mass proportional to its volume multiplied by its positive relative density. The encoder requires the root scale to equal 1 and reads omitted `densityScale` values as 1 for legacy packets. Lean checks consistency with the supplied ratios. Physical densities remain input assumptions. Overlaps count once for each contributing part. Lean checks each mass to relative tolerance 10⁻¹². For the center and each inertia column, the allowed Euclidean error is 10⁻¹² × √(1 + ‖expected‖²) in the reported units. All three columns are checked even when spin is zero. Lean separately requires exact symmetry and three strictly positive leading principal minors for positive definiteness. The kernel computes each rotated principal contribution and the parallel-axis term m r × (e × r) for each basis vector e. The separate theorem `Mechanical.parallelAxis` proves the kinetic energy decomposition for any finite list of integer masses and offsets with zero mass-weighted first moment. This algebraic result holds in common exact units. Recorded floating-point observations use the bounds above.

The validated tensor supplies angular momentum for the energy reading and [spring transfer checks](lean/Transfer.lean). A successful check covers that snapshot and the recorded spring impulses. It cannot validate the fit of a collider to the original mesh, the intervening trajectory or a collision response. [Regression tests](../tests/compound.test.ts) change one observation at a time and require rejection for altered dimensions, rotation, density ratio, mass allocation, center, inertia and spin after the impulse.

## Verify spring energy

From the studio directory, run the pendulum scene in a temporary workspace.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/pendulum-wave.json > /dev/null
  npm run -s x simulate '{"steps":120,"stride":120,"energy":true,"certificate":{"tick":60,"mechanical":true,"check":true}}'
)
```

The native run recorded 0.0003146000212 J of spring energy across 14 cables and seven pendulums at tick 60. The offline checker also verified the exported JSON. Spring energy checks were introduced in version 6. The format supports up to 64 links and 64 stationary supports. Dynamic endpoints refer to the same poses used for kinetic energy. The checker validates distinct endpoints, requires a dynamic body per link and rejects missing or unused supports.

[Mechanical.lean](lean/Mechanical.lean) rotates each local anchor into world space. With binary scale s the coordinates have denominator s³. Bounded integer Newton iteration proposes a lower distance, and the kernel checks that the squared lower and upper distances enclose the observed squared distance. Their difference is at most 1/s³ mm. A failed bracket cannot pass verification.

The checker evaluates extension and compression separately. Only extension contributes to a tension-only cable. A point spring has zero rest length, so its stored energy uses the squared distance directly through the same formula. `Mechanical.springEnvelope` proves the bound for rational distances in a bracket, including brackets crossing the rest length. Both bounds on the sum must agree with the reported spring energy to within 10⁻¹⁵ J. This checks stored energy at the selected instant. The separate impulse checks below test the discrete damping law. Work between frames and the physical stiffness of the modeled object remain outside these checks.

## Verify the spring solve

Implicit springs use version 8. A scene with any symplectic link uses version 9. The offline checker continues to accept version 6 for stored energy and version 7 for the spring equations. Versions 7 through 9 require an equation record on every link. Use the pendulum example above with `"profile":true` to find the largest residual. Inspect the returned `springChecks` count for the selected substep. Each axial spring or cable has one signed equation and each point mount has three world-axis equations. A rejected spring check identifies its zero-based equation index in packet order.

For substep duration h in seconds, stiffness k in N/m, damping c in kg/s, initial extension x in mm and predicted closing velocity u in mm/s, Lean checks the scalar impulse J in kg mm/s.

```text
elastic = h k x
implicit velocity term = h (c + h k) u
symplectic velocity term = h c u
J = elastic − velocity term
```

Cables clamp J to a nonnegative value. Axial links shorter than 10⁻¹⁰ mm or slack cables below rest length must report zero impulse and a zero closing-speed placeholder. The checker accepts an absolute error of 10⁻⁸ kg mm/s plus 10⁻¹⁰ times the sum of the magnitudes of both terms. It uses exact integers over a common binary scale. This checks the equation against the reported initial separation and final solver prediction. Version 7 trusts those observations. Versions 8 and 9 also check them against the anchor poses and predicted body motions. Subsequent collision response can change velocity.

`Mechanical.springLoss` proves a separate identity for an isolated bilateral axis with effective mass m, initial speed v, final speed u, impulse m(u − v) and final extension x − hu. Twice the mechanical energy lost equals m(u − v)² + k(hu)² + 2chu². The last term is viscous dissipation. The other terms are integration losses. This conditional identity does not establish the same balance for a complete coupled scene.

## Verify spring momentum transfer

The same [mechanical request](#verify-spring-energy) records a version 8 observation on either backend. For the pendulum example, look for 14 `springChecks`, 14 `closingChecks` and seven `transferChecks`. The indices in `failedSample` start at zero. A `spring` failure selects an equation in link and axis order, a `closing` failure selects a link, and a `transfer` failure selects a body from `mechanical.suspension.transfers`.

[Transfer.lean](lean/Transfer.lean) reconstructs the initial world-space anchors from the recorded centers, rotations and local attachment offsets. It checks separation, projects each axial impulse onto its direction and uses the three signed world-axis components directly for a point mount. Each moving endpoint receives the appropriate sign. Angular impulse is the cross product of its center-relative arm with the signed impulse. The checker sums all contributions on each dynamic body before comparing the change in linear and angular momentum. It uses the collider inertia calculated by [Carrier.lean](lean/Carrier.lean).

Two velocity changes matter. The backend receives the spring impulses before its integration step. The spring solver also predicts half a substep of gravity, held force and torque. Lean checks both against the same initial velocities. The anchor velocity combines the predicted center velocity with the cross product of spin and the rotated arm. For an active axial link the reported closing speed must match the projection of the relative velocity. For a point mount the checker compares all three components. Inactive links retain the zero placeholder.

Momentum residuals use the Euclidean norm. Let M be the sum of the componentwise absolute magnitudes of the initial and final momenta and each impulse contribution. The native and prediction bounds are 10⁻⁸ + 10⁻¹² M. The Rapier backend bound is 10⁻⁶ + 2 × 10⁻⁶ M to allow for single-precision state updates. Units are kg mm/s for linear momentum and kg mm²/s for angular momentum. Anchor speeds use an absolute allowance of 10⁻⁸ mm/s plus 10⁻¹² times the summed absolute endpoint speed components. Axial directions use the recorded length after checking it against the geometric distance within 10⁻¹⁰ mm plus a relative allowance of 10⁻¹².

These bounds check the net spring update on the supplied bodies. Contributions that cancel on a body can hide individual application errors. The checker assumes the reported masses, collider dimensions, external loads and raw state came from the intended scene. It cannot authenticate those observations, establish integration accuracy over time or verify subsequent collisions through this request.

## Symplectic spring verification

Version 9 requires the same transfer records as version 8. It marks each symplectic link with `integrator` set to `symplectic`. Unmarked links retain the implicit law. Changing the integrator can change the required impulse even with identical stiffness, damping and closing speed. A stationary link can satisfy both laws.

[Mechanical.symplecticInvariant](lean/Mechanical.lean) proves that m v² + k x² + h k x v stays constant for an isolated undamped oscillator in exact rational arithmetic, given the kick m(u − v) = h k x and drift to x − h u. This modified energy includes a cross term. The theorem assumes the ideal update. The observation checker separately checks the supplied impulses and momentum transfers within tolerance. Neither proves long-run accuracy for floating-point trajectories. See the [ten-cycle benchmark](../docs/PHYSICS-BENCHMARK.md#spring-refinement).

## Fiber bending

Mechanical observations with any `bendHz` layer use version 10, including all transfer data when rigid springs are present. For each enabled layer the packet records its bending frequency and one rest fraction r per joint and tip pair. The SDK exposes r through `world.strandNodes(name)[i].jointFraction`. It is the lower rest link length divided by the sum of both rest lengths.

Let j and t be the joint and tip displacements from the moving rest shape. The layer adds ½ m (2π bendHz)² ‖j − r t‖² per strand to `fiberSpringJ`, converted from kg mm²/s² to joules. [Mechanical.lean](lean/Mechanical.lean) rebuilds that term from the raw positions and targets using scaled integers. The checker trusts the reported material parameters and rest fractions. It checks packet structure, ranges and the combined restoring energy within the mechanical tolerance.

For the implicit prediction let a = 1 + (2π frequencyHz h)² and b = (2π bendHz h)² with substep duration h. The uncoupled prediction changes by −d at the joint and +r d at the tip, where d = b (j − r t) / (a + b (1 + r²)). The rational identity `bendSolve` proves the two resulting equations under this correction. `linkProjection` proves cancellation of the two linearized length errors for an equal-mass update. The solver repeats that update twice and enforces the existing tilt and length limits. These conditional identities cover local algebra. They do not establish exact nonlinear convergence, floating-point correctness or collision-free motion.

Run `TEST_LEAN=1 node --import tsx --test --test-name-pattern='bend energy' tests/contact-certificate.test.ts` to verify both backends and reject changes to the frequency and a fraction in the final group.

## Fiber contact with a solid

[Mechanical.lean](lean/Mechanical.lean) includes two rational identities for [strand contact](../docs/MODELING.md#simulating-contact-with-solid-bodies). `taperedPlane` takes the endpoints' signed distances from one supporting plane and their two radii. If each endpoint clears that plane by its radius, linear interpolation of the center and radius clears it everywhere on the link. This covers the wider pinned end as well as a tip of zero radius.

`strandImpact` assumes a frictionless impulse j satisfying (p² + q² + w) j = −v. The mobile weights are p and q, w includes the rigid response in units of node mass and v is the signed initial normal speed. The theorem proves zero final relative normal speed and the work identity 2 v j + (p² + q² + w) j² = v j. For an approaching pair with nonnegative j the right side is nonpositive. This identity concerns the velocity solve. Projection can change elastic and gravitational energy.

These statements are conditional on the geometry or impulse hypotheses. They do not certify a recorded collision, establish that the floating-point implementation met the hypotheses or cover motion between samples. The [independent press test](../benchmarks/fibers/README.md#physical-bristle-press) checks rendered geometry against a moving box at tick ends.

### Swept solid timing

[Strand.lean](lean/Strand.lean) checks four interval rules over rationals. Given a valid bound on travel, `solidClear` combines the two endpoint lower bounds. Given a bound on closing speed, `solidPlane` checks the lifetime of one separating plane. `solidCover` joins forward and backward coverage. When neither plane alone covers a grazing passage, `solidBlend` weights their lower bounds by 1−t and t. Each link endpoint must pass the quadratic test with the same weights so the bound extends to the entire tapered segment. The engine still has to supply valid geometric bounds in floating point.

The [generator](lean/generate.ts) runs [one upright fiber](strand-fixture.ts) against three shapes on each backend. The upper link tapers from 0.174 mm to zero over 5 mm. A solid travels 6 mm from x = −4 mm. Write d = 4 − 6t and k = 0.174/5. At sphere contact, d √(1 − k²) = 1.087. For a box or upright cylinder, the lower rim meets the taper when (d − 1) √(1 − k²) = 0.1218. These equations assume a centered horizontal transit at z = 7.5 mm.

`straightEntry` checks that the squared equation changes sign on the approaching branch within 0.0000002 tick of the recorded time. Lean evaluates integer inequalities using the exact binary fraction. It also checks that adding roughly 0.001 tick fails each case. This validates these six reported times against an independent formula. The fixture geometry, timing model and extraction of observations remain trusted. Rotation, response impulses and general trajectories are outside this check.

`straightBracket` checks both ends of the reported interval using the actual start and end x coordinates. This matters because the backends can produce slightly different travel distances. The generator checks 726 paths across both backends. Alongside the original six, the grid covers five heights from 7 to 9 mm, four speeds from 960 to 2,400 mm/s and starts at −3 and −5 mm. Spheres have seven lateral offsets from 0 to 1.25 mm. The generator checks the initial coordinates including Rapier's single-precision rounding, then requires unchanged lateral and vertical coordinates. Every interval must be on the approaching branch, no wider than 2⁻²⁴ tick, and straddle the 10⁻⁸ mm penetration threshold. Shifting any of the 566 hit intervals forward by approximately 0.001 tick must fail. For the 160 reported misses, the lateral separation must be sufficient even at x = 0, and a fabricated hit must fail.

For a sphere with center (x, y, z), the boundary equation is √(x² + y²) √(1 − k²) = 1 + k(10 − z) − 10⁻⁸. For the two centered extrusions replace the radial distance with −x − 1 and use k(11 − z) − 10⁻⁸ on the right. Lean evaluates the squared inequalities with integers. These one-substep tests assume linear translation, an upright upper link, and the known fixture dimensions.

### Verify a moving fiber against a sphere

Version 11 records one link of one dynamic fiber layer and one listed sphere. Both native and Rapier support this check. Set `dynamics.ccd` and `dynamics.solidContacts` on the layer. Use a one-based tick and substep (default substep 1), with zero-based links 2i for joint to root and 2i+1 for joint to tip. Select only `fiber`, `tick`, optional `substep` and optional `check`. The selection works between saved frames.

Run this example from studio with Lean available. The subshell keeps its revision store separate from the active project.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module -e "
    import { movingCrossing } from './examples/fiber-crossing.ts'
    console.log(JSON.stringify({base:1,label:'Fiber crossing',scene:movingCrossing()}))
  " | npm run -s x replace -
  npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"fiber":{"entity":"brush","body":"shoe","link":0},"check":true}}'
)
```

The example moves and rotates the pad while a sphere travels obliquely through the bristle. On native, the reported interval was [0.4354241490, 0.4354242087] of substep 1, rounded outward. `entry.lower` and `entry.upper` use fractions of the **selected substep**. The link coordinate `entry.t` runs from the joint to the selected end. A null entry reports a miss. Recheck the exported JSON with `npm run -s physics:check observations.json EXPECTED_SHA256` using the path and digest from the response.

The [checker](lean/Fiber.lean) reconstructs motion from the two recorded poses. It linearly interpolates the sphere center, joint and end in world space. The link radius varies linearly from joint to end. Define clearance as the squared relative distance minus the square of the combined radius reduced by 10⁻⁸ mm. For a hit, the checker requires nonnegative clearance everywhere through the lower time and a strictly negative value at the upper time and recorded link coordinate. The interval can span at most 2⁻²⁴ of a substep. For a miss it checks the entire interval, including pairs skipped by the solver's distance tests.

At fixed time this expression is quadratic along the link. At fixed link coordinate it is quadratic in time. The checker evaluates endpoint and mixed coefficients over exact integers and bisects a time interval if the mixed term alone cannot establish clearance. [Separate rational lemmas](lean/Strand.lean) prove the expansion and a sufficient nonnegativity test. The checker returns `inconclusive` after eight levels without a proof. Reduce the substep duration and rerun. A detected contradiction returns `rejected`. An unresolved solver search stops export for the selected link.

These checks cover the recorded prediction when that target is processed. Other targets can already have moved the link. A second link may take precedence in the response. The result does not certify the impulse, post-contact trajectory, exact rotational arc, scene provenance or all links in the brush. The position capture, interpolation model and translation to the predicate remain trusted.

The [moving-fiber grid](moving-fibers.ts) feeds the same runtime predicate into the Lean generator for both backends. It varies the solid's lateral position, the selected half of the bristle and the pad's spin. The 40 sphere cases include 22 entries and 18 misses. The end-to-end tests also delete a recorded entry, change the witness coordinate and force an inconclusive near-tangent interval.

### Verify a moving fiber against a box or cylinder

Use the same `certificate.fiber` selection as for spheres. Version 12 observations store the shape, local half-extents in mm, orientation quaternion in XYZW order and world positions before and after prediction. A fixed, dynamic or kinematic target may translate and can be tilted. Its orientation must stay constant over the selected substep. The solver still simulates turning targets, but the certificate request fails when the two target poses differ in orientation. The carrier can turn. Certification follows the predicted straight paths of its strand nodes.

Run the full [press](../benchmarks/fibers/README.md#continuous-solid-contact) in an isolated revision store from studio.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module -e "
    import {pressScene} from './examples/press.ts'
    const scene=pressScene(true)
    scene.fibers.brush.dynamics.ccd=true
    console.log(JSON.stringify({base:1,label:'Press sweep',scene}))
  " | npm run -s x replace -
  npm run -s x simulate '{"steps":39,"stride":39,"certificate":{"tick":39,"substep":2,"fiber":{"entity":"brush","body":"shoe","link":3353},"check":true}}'
)
```

Both backends reported the same first link in this run. On native its tip crossed the penetration threshold between 0.4644454121 and 0.4644454718 of substep 2. The certificate verifies that link's prediction within this substep. It makes no claim about earlier ticks or other links. Run `npm run -s physics:check PATH SHA256` with the returned observations path and digest to regenerate the proof independently of the simulator process.

The [engine](../src/physics/fiber-certificate.ts) proposes a list of time intervals and separating plane normals. [Lean](lean/FiberSolid.lean) reconstructs target-local positions from the original coordinates, carrying the squared quaternion norm as an integer denominator. It checks interval coverage in order from time zero through the lower bound (or the full step for a miss). Every plane must separate both tapered endpoints at both ends of its interval by the appropriate radius less the penetration tolerance. The distance projected on a fixed normal is affine in each parameter separately, so these four inequalities cover the whole patch. The checker uses the exact support of the box or circular cylinder and compares radicals by sign-aware squaring. A zero-radius tip requires strict interior penetration beyond tolerance for a hit.

For an entry, Lean checks the upper time and reported link coordinate against the signed distance and requires a bracket no wider than 2⁻²⁴ of the substep. It can refute a missed penetration at a proposed earlier point. Failed plane coverage alone yields `inconclusive`. Plane generation has a 64-interval search budget and a depth limit of 12. Separate rational lemmas in [Strand.lean](lean/Strand.lean) check the interpolation and a radical comparison. They do not establish full correctness of the checker or the floating-point solver.

The moving-fiber grid also exercises 40 tilted box paths (34 entries) and 40 tilted cylinder paths (26 entries). The tests independently check the press, altered half-extents, deleted entries, passing beside a tip and unsupported changing orientations.

### Declare impact laws

The optional `certificate.laws` array requests individual checks on the impulse applied to the selected fiber link during a sweep. It works with native and Rapier. The [compiler](../src/physics/impact-laws.ts) accepts a fixed vocabulary, validates units and ranges through the command schema, and generates [Lean predicates](lean/ImpactLaw.lean) with exact integer inputs. Agents can select laws and set a speed tolerance. Use the separate `formulas` option below for custom comparisons.

Run the following from studio with Lean installed. The two requests use the same authored scene and different tolerances.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  node --import tsx --input-type=module -e "
    import { frictionCrossing } from './examples/fiber-crossing.ts'
    console.log(JSON.stringify({base:1,label:'Impact laws',scene:frictionCrossing('rapier',1)}))
  " | npm run -s x replace -
  for tol in 0.0001 0; do
    npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"fiber":{"entity":"brush","body":"shoe","link":0},"laws":["coulomb","normalClosure","passivity"],"velocityToleranceMmS":'"${tol}"',"check":true}}'
  done
)
```

The measured final slip in this Rapier example was about 0.000063 mm/s. All three checks passed with the default 0.0001 mm/s tolerance. At zero tolerance the first failed check was `coulomb`. Inspect `status`, `failedCheck` and the recorded `impact` fields. Run `npm run -s physics:check PATH SHA256` to repeat the check on the exported observation. A missing entry, a miss or a link that received no swept impulse cannot satisfy a law request and stops export.

Version 13 records relative velocities immediately before and after the impulse and the impulse per unit mobile node mass. Each vector uses mm/s in normal, tangent and bitangent order. Let J denote that impulse vector, v the final relative velocity, u the initial relative velocity and B = μ Jₙ. The subscript t selects the two tangent coordinates.

| Law | Acceptance condition |
| --- | --- |
| `normalClosure` | Approaching initial motion, positive normal impulse and absolute final normal speed within the selected tolerance |
| `coulomb` | Positive normal impulse and ‖Jₜ‖ ≤ B + 10⁻⁹ mm/s. Either ‖vₜ‖ is within the sticking tolerance or Jₜ·vₜ + B ‖vₜ‖ ≤ 10⁻⁴ mm²/s² |
| `passivity` | J·(u + v) ≤ 10⁻⁴ mm²/s², bounding twice the work per unit mass in the local relative frame |

`velocityToleranceMmS` ranges from 0 to 1 and changes the closure and sticking tests only. Select any nonempty subset without duplicates. The [symbolic checks](lean/Strand.lean) establish normal closure and opposition to final slip under the coupled equations and local passivity for a positive semidefinite response. The proof generator also evaluates all three laws on eight measured sphere impacts across four coefficients and two backends.

The observation capture, choice of contact frame and reported impulse remain trusted. These laws test a single instantaneous velocity change. They do not certify global energy conservation, later projection, the full tick, or an object's real-world material properties.

### Write an impact formula

Agents can supply their own comparison in a version 14 observation. Try this in the Rapier example under [Declare impact laws](#declare-impact-laws) after loading the crossing scene.

```sh
npm run -s x simulate - <<'JSON'
{
  "steps": 1,
  "certificate": {
    "tick": 1,
    "fiber": {"entity":"brush","body":"shoe","link":0},
    "formulas": [
      {"name":"inward", "expression":"before.n < 0"},
      {"name":"slip", "expression":"sq(after.u) + sq(after.v) <= sq(0.0001 * mm_s)"}
    ],
    "check": true
  }
}
JSON
```

The first comparison checks approach. The second compares squared tangential speed with the square of the allowed speed. Reduce the limit to 0.00001 mm/s to see a rejection in this scene. A rejected formula gives `failedFormula` and its zero-based `failedSample` index. A successful export without checking has status `unchecked`. For offline verification use `npm run -s physics:check PATH SHA256` with the returned observations path and a separately retained digest.

| Input | Meaning |
| --- | --- |
| `before`, `after` | Relative velocity immediately before and after the impulse |
| `impulse` | Impulse per unit mobile node mass in mm/s |
| `.n`, `.u`, `.v` | Select normal or either tangential coordinate of one of those vectors |
| `mu`, `mm_s` | Dimensionless friction coefficient and one mm/s respectively |

Use parentheses, unary minus, multiplication, addition, subtraction, `abs(x)`, `sq(x)` and one comparison from `< <= == >= >`. A formula must mention at least one measured field. Addition and comparison require matching velocity powers. Zero can take any unit. For instance `after.n < 1` mixes speed and a dimensionless number. Write `after.n < 1 * mm_s`. The returned `formulaChecks` give the velocity exponent for each comparison. Preset laws can run alongside formulas. Specify any formula tolerance explicitly.

Use up to eight distinct names (letter first, then letters, digits or underscores, up to 48 ASCII characters total). Each expression allows 512 characters, 96 tokens and scaled degree eight. Each leaf counts as one degree, products add degrees, squares double them and sums take the larger degree. Use ordinary decimal notation with a leading digit, up to 24 characters per literal. Bare constants round once to binary64, just like observations. Use `exact(0.1)` for the rational number 1/10. The argument must be a single unsigned decimal literal. Write a minus sign outside the call for negative values. The compiler tracks decimal places separately from binary scale and physical dimensions. It clears powers of ten with integer multiplication. For example, `mu + exact(0.1) + exact(0.2) == mu + exact(0.3)` holds for every recorded friction value. The comparison `mu + exact(0.1) == mu + 0.1` fails because the binary64 value is slightly larger. This syntax affects formula constants only. Lean compares the resulting values with exact integer arithmetic after clearing positive powers of the shared denominator.

The local compiler accepts a fixed grammar and generates numbered Lean statements. Replay rebuilds the statements from JSON and the local specifications. The compiler, unit checker and recording process remain trusted. A proof applies to the chosen comparison on this one observation. It cannot establish the accuracy of the input data or the solver across all scenes.

### Diagnose a failed formula

When a request contains `formulas`, inspect `certificate.formulaViolations` after simulation or `formulaViolations` from the offline checker. An empty list means the local evaluator found no failed comparisons. With `check:false` the status remains `unchecked`. Run Lean for independent verification of the generated statements. If Lean accepts a packet that has local violations, or rejects a formula the evaluator found clean, the checker returns `error`.

Each failing formula contributes one entry in declaration order. The evaluator counts every failed comparison and selects the sample with the largest absolute difference among failures. Ties go to the earliest sample. This sample may differ from Lean's first rejection. A fiber impact has sample index zero regardless of the formula index.

| Field | Meaning |
| --- | --- |
| `name`, `operator` | Declared formula and comparison symbol |
| `count`, `sample` | Number of failures and zero-based index of the worst one |
| `left`, `right` | Exact decimal strings for both sides, in the units from `formulaChecks` |
| `difference` | Left minus right as a signed decimal string. Zero still fails a strict inequality. |

The evaluator uses integers and a common scale to compare all readings without floating-point cancellation. The parsing and measurement inputs are shared with the Lean generator. The diagnostic strings preserve the exact values of those inputs, including any binary rounding that already occurred in the simulation. Round only for display.

To test candidate limits on a saved packet, pass a JSON array of comparisons to the CLI or call `diagnoseImpact(observationsText, formulas)` from the SDK. Omit the array to reuse the saved comparisons.

```sh
npm run -s physics:diagnose -- /path/to/observations.json '[{"name":"load","expression":"impulse.n < 121 * kg * mm_s"}]'
```

This reads the packet without writing a revision, generating proof files or rerunning physics. The response includes the original `observationsSha256`, candidate `formulas`, unit metadata, point count and violations. It always returns `status: "unchecked"`. A successful command means evaluation finished. Inspect the violations array to decide whether the comparisons held. Use a rigid packet or a fiber packet containing an impact reading. Geometry alone cannot supply impulse data. Keep independent evaluation cases separate from the packets used to tune limits.

### Review saved impact evidence

Use `review_impact` through MCP, the SDK or the CLI. Start with a rigid certificate or a fiber certificate that recorded an approaching impulse. Supply its workspace packet ID and original observation digest. The default mode appends formulas, retains all existing checks and runs Lean. Combined formulas must have distinct names and stay within the original limits. Use `check:false` to export without Lean.

```sh
(
  set -e
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/glancing.json >/dev/null
  npm run -s x simulate '{"steps":1,"certificate":{"tick":1,"sweeps":true,"materials":true}}' > "$AGENTIC3D_HOME/run.json"
  node -e '
    const {packetId,sha256} = require(process.env.AGENTIC3D_HOME + "/run.json").certificate
    console.log(JSON.stringify({packetId,sha256,formulas:[{name:"compressive",expression:"impulse.n >= 0"}]}))
  ' | npm run -s x review_impact -
)
```

The response contains a new `certificate`, the `review` record and a path to its `review.json` manifest. The record lists the parent and candidate packet IDs, SHA-256 digests and custom formulas. The command keeps the saved revision, measurements, filters and built-in laws. It leaves the original files and scene history untouched. The candidate can be reviewed again or [replayed against the original scene](#verify-contact-materials-and-replay-a-scene).

Use `mode:"replace"` only when evaluating an alternative set of custom comparisons. A successful replacement says nothing about omitted formulas. The manifest is an unsigned change record. Keep trusted digests separately. Checking a saved observation does not resimulate the scene or validate new physical measurements.

### Check rigid impacts with formulas

Omit `fiber` to apply each comparison to every matching native rigid contact point. The version 15 packet retains the point samples and filter. Lean evaluates the built-in contact checks and the custom comparisons on the same reading. Pair, point, substep and subdivision filters work as for ordinary contact certificates. The product of the number of formulas and selected points may be at most 256. An empty selection fails.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s open -- examples/contact-stress.json
  npm run -s x simulate - <<'JSON'
{
  "steps": 3,
  "certificate": {
    "tick": 3,
    "check": true,
    "formulas": [
      {"name":"separation","expression":"after.n >= -0.00001 * mm_s"},
      {"name":"load","expression":"impulse.n < 120 * kg * mm_s"}
    ]
  }
}
JSON
)
```

This example intentionally rejects `load` at sample index 3. That contact between left and middle carries about 120.06 kg·mm/s along the normal. The local report gives `count: 1` and a positive difference of approximately 0.05997 kg·mm/s. Raise the limit to 121 to pass all five samples. Alternatively, filter to `"pair":["middle","right"]` to test only that pair. For a failed rigid formula, `failedSample` indexes the packet's samples, `failedFormulaIndex` indexes the requested formulas and `failedFormula` gives the name. All indices start at zero.

| Rigid field | Meaning |
| --- | --- |
| `before`, `after` | Relative point velocities including spin, in mm/s |
| `impulse` | Full contact impulse in kg·mm/s |
| `.x`, `.y`, `.z` | World components of the three vectors above or of the dimensionless `normal` |
| `.n` | Dot product with the recorded normal, evaluated exactly at scaled degree two |
| `mu`, `restitution`, `threshold` | Friction and restitution coefficients and the bounce cutoff speed in mm/s |
| `kg`, `mm_s` | One kilogram and one millimetre per second |

Pair filters match in either order. World components always follow the stored `sample.pair` order. Relative velocity is the first body's point velocity minus the second's, and the impulse acts on the first body. Reversing the filter leaves these signs unchanged. Replay rejects repeated point identifiers within the same pair, substep and subdivision, even when one record reverses the pair.

The unit checker tracks mass and velocity powers independently. A rigid impulse cannot be compared directly with velocity. Fiber impulses already include division by mobile node mass. On a rigid contact the normal projection uses all three world components, including for oblique contact. Ordinary contact checks enforce a near-unit normal. Formula checks apply to observed points and cannot detect a missing collision. Use a separately retained digest to replay a specific record, and use `balances:true` for body-level checks across all contacts in a subdivision.

The independent [oblique impact test](../tests/oblique-reference.test.ts) predicts both bodies’ velocities from conservation of momentum and restitution for nine frictionless sphere cases. The frictionless cases also check that neither sphere spins up. Two additional cases use unequal radii and masses with nonzero initial spin. For a solid sphere the inverse tangential response includes translation and rotation, giving 1/m + r²/I = 7/(2m). The test divides initial surface slip speed by the sum of both responses, caps the resulting impulse by the Coulomb limit and predicts the resulting velocities and spins. One case slides and one sticks. These are analytic reference cases under idealized assumptions. Real material calibration needs separate measured data.

### Parallel solver experiments

Separate the implementation, reference and review tasks so an agent cannot change both a solver and its acceptance test unnoticed. Give each worker an isolated `AGENTIC3D_HOME`. Keep a common baseline revision, scene digest, timestep and units.

1. **Reference author** derives expected outputs independently of solver code. State the physical assumptions, observables and tolerances up front. Include a case where a plausible incorrect answer fails. For an oblique frictionless impact the component along the line of centers changes, while tangential velocity and spin stay constant. A solver that conserves total momentum can still get these components wrong.
2. **Solver author** implements the candidate against the existing simulation interface. Record the backend, configuration and timing. Run identical scenes at smaller timesteps to separate discretization error from a wrong physical model.
3. **Reviewer** runs the reference cases and tries to falsify the claims. Vary mass ratio, orientation, point order and impact speed. Replay the signed-off observation digest and try altered records independently. Record the smallest counterexample and distinguish a rejected equation from a checker timeout.
4. **Integrator** compares baseline and candidate on the same cases. Keep new counterexamples as regression tests. For claims about physical accuracy, compare with held-out measurements and report uncertainty separately from numerical residuals.

From `studio/`, exercise the oblique reference and the certificate rejection tests with local Lean installed.

```sh
AGENTIC3D_HOME="$(mktemp -d)" TEST_LEAN=1 node --import tsx --test \
  --test-name-pattern='oblique two-body|rigid formulas|custom impact equations' \
  tests/oblique-reference.test.ts tests/contact-certificate.test.ts tests/strand-friction.test.ts
```

## Support edge moments

[Support.edgeBalance](lean/Support.lean) proves the moment identity used by the [support audit](../docs/MODELING.md#check-tipping-and-sliding-under-acceleration). For each counterclockwise horizontal edge, measure the load arms from a point on that edge. Let D be the downward component of effective gravity, with D positive. A load at (x, y, h) intersects the plane at (x + h gₓ/D, y + h gᵧ/D). The theorem equates the sum of individual restoring torques along the unnormalized edge to the edge determinant using the projected mass first moment multiplied by D. It keeps all quantities integral by avoiding division. Dividing by edge length and converting acceleration to m/s² gives the normal force in N times the signed edge distance in mm.

The generated Lean suite checks this algebra for any finite list of integer masses and arms. The theorem assumes the edge and load inputs. It does not certify mesh clipping, measured forces, friction or floating-point execution. [Runtime tests](../tests/support-audit.test.ts) independently sum the torques of two loads about four edges of an elevated rotated pad under 24 acceleration directions.

## Sampled support reactions

[Support.sampledQuadratic](lean/Support.lean) proves the three-point second difference for quadratic motion after clearing denominators. With positive neighboring intervals L and R in seconds, acceleration equals twice the difference between outgoing and incoming secant velocities divided by L + R. For general motion this is an estimate.

[The implementation](../src/support-forces.ts) sums the forces m(a − g) and their moments about a point on the plane. Given resultant force F and moment M, the pressure center relative to that point is (−Mᵧ/Fz, Mₓ/Fz) when Fz is positive. [Support.pressureBalance](lean/Support.lean) proves that applying F there and adding the remaining yaw torque reproduces M, with the denominator cleared. Both proofs use integer arithmetic. Neither checks a particular floating-point trace.

[Tests](../tests/support-audit.test.ts) exercise game tick conversion on both backends, free fall and two equal masses moving oppositely 16 mm apart in height. In the last case, net horizontal acceleration vanishes while the 1.024 N mm couple pushes the required pressure center 2 mm outside the pad.

## Rotating loads

[Support.spinBalance](lean/Support.lean) sums the moments of tangential and centripetal acceleration for a finite collection of masses at fixed local offsets. It proves the sum equals Iα + ω × (Iω) in common integer units. I acts on v by summing m r × (v × r). The proof assumes the supplied angular rates and accelerations. It does not verify the motion samples or any measured tensor.

The [support audit](../src/support-forces.ts) estimates two world angular velocities from the shortest quaternion arcs. For intervals L and R, the central rate weights the incoming velocity by R/(L+R) and the outgoing one by L/(L+R). Angular acceleration is twice their difference divided by L+R. The audit evaluates torque in the central body frame, rotates it to world axes and converts kg mm²/s² to N mm. [Regression cases](../tests/support-audit.test.ts) cover an accelerating rotor, a fixed-speed tilted box on both solvers and opposed compound weights with a separately derived pressure radius.

## Combined contact friction

[The footprint solver](../src/support-friction.ts) represents a unit share of the normal load by (x, y, u, v, xv − yu). Positions are relative to the pressure center in units of the farthest vertex radius R. Horizontal traction per normal force is divided by the common coefficient μ. Thus (u, v) lies in the unit disk. An interior contact can be split over vertices using the same traction ratio, preserving force and torque. Exactly on an edge, all normal load must remain on that edge.

For positive μ and normal force N, the target is (0, 0, Fx/(μN), Fy/(μN), yaw/(μNR)). The solver projects onto the convex hull using at most six active contributions and 96 iterations. Feasibility requires nonnegative weights, a sum within 10⁻⁹ of one and normalized residual at most 10⁻⁹. A separating direction (a,b,c,d,e) gives the minimum score ax + by − hypot(c − ey, d + ex) at each vertex. A normalized minimum exceeding the target score by more than 10⁻⁹ excludes the request. The result reports the separator, gap, radius and any restricting edge. Zero friction rules out nonzero traction and yaw directly. Inconclusive projections remain unresolved.

[Support.minimumTraction and Support.separated](lean/Support.lean) prove the disk minimization rule and preservation of a score gap under nonnegative combinations in integer arithmetic. They do not certify individual floating-point solver runs. [Tests](../tests/support-friction.test.ts) independently reconstruct forces, pressure and yaw in 11,000 generated cases, check a separating direction against every vertex and exercise exact center and edge limits.

## Checking individual support observations

Enable [friction evidence](../docs/MODELING.md#verify-friction-evidence-with-lean) in an inertial support audit. To check a saved version 1 or version 2 packet independently in the SDK, read the JSON and call `await verifySupportFriction(packet)`. To inspect or archive the exact statements use `await supportFrictionSource(packet)`. Both regenerate the source from validated numeric inputs and the local [SupportEvidence.lean](lean/SupportEvidence.lean) specification. A reviewer can run the generated file with Lean 4.24.0 and `-DwarningAsError=true`.

Each sample uses exact integer multiples of a shared power of two for all finite binary64 inputs. The proof ignores the solver’s reported residual. It compares the squared radius to the maximum squared vertex distance with relative tolerance 10⁻¹².

- A feasible witness has one to six forces at footprint vertices. Each normal force must be positive. Each squared tangential force must be within its squared Coulomb bound, allowing 10⁻¹² relative rounding. Lean recomputes the normal force, both shear components, both first moments about the supplied pressure center and the yaw moment. Component tolerances are 10⁻⁸ times N, μN, RN and RμN respectively. A zero scale requires exact agreement.
- An infeasible witness can show excess shear directly or nonzero torque at zero friction. Otherwise the checker requires a strictly positive separating gap at every vertex, retaining at least half the reported gap before squaring. An edge restriction requires exact collinearity and a supporting segment containing the pressure center and every collinear vertex.
- The packet digest binds submitted demands, witnesses, sample labels, axis and unchecked labels. The proof digest binds the regenerated source. Neither replaces checking the scene and how the observations were acquired. The SDK checks submitted observations only. The audit separately requires full sample coverage.

[Tests](../tests/support-certificate.test.ts) change forces, contact locations, friction, requested torque, separators and edge restrictions. They also replay a pinned five-sample game audit and reject mismatched digests.

## Reconstructing support loads from motion

Version 2 adds [SupportMotion.lean](lean/SupportMotion.lean) to the individual friction checks. Look for `version: 2` in the verifier result. An older version 1 packet checks friction against supplied force and moment demands only. Source hashes depend on the checker revision. Regenerating version 2 observations can also change packet hashes when tipping or nonpositive reactions were previously unchecked.

Each version 2 packet includes gravity, support height, masses, optional local inertia tensors, sample labels and a shared table of world positions and orientations. The first and last frames provide the bounds for the first and last differences. The [encoder](../src/support-motion.ts) requires strictly increasing times and accounts for each interior frame exactly once, either as a submitted observation or as unchecked. It converts ticks to seconds with the recorded timestep and checks alignment of physics samples. All three poses used by each statement come from this table.

For each submitted row the kernel independently computes the following quantities.

1. For intervals L and R in seconds and displacements Δ₋ and Δ₊, acceleration is 2(LΔ₊ − RΔ₋)/(LR(L + R)). Each mass contributes m(a − g)/1000 N when coordinates are millimeters. The checker compares the sum with the recorded horizontal and vertical forces.
2. For rotating loads, the encoder derives world angular velocities from consecutive orientations using the same shortest-arc rule as the simulator. Lean checks each velocity against both endpoint orientations before using the local tensor and sample times. It calculates the weighted central spin, angular acceleration and torque Iα + ω × (Iω) in body axes, rotates back to world axes and checks the summed intrinsic torque.
3. For positive normal demand Lean sums arm × force about the reported pressure center on the support plane and adds the checked intrinsic torque. The X and Y moments must vanish and the Z moment must agree with the reported yaw. This tests the pressure location without repeating the runtime division by normal force.

For each interval, [SupportMotion.arc](lean/SupportMotion.lean) computes the relative world rotation as the final quaternion times the conjugate of the initial one. It chooses the sign with positive scalar component and rejects ambiguous rotations with absolute scalar component at or below 5 × 10⁻⁸. It compares this rotation to the quaternion exponential of v = Δt ω / 2, checking each component within 10⁻¹¹. A squared half-angle cap of 2.467401100273 (approximately π²/4) rules out additional turns in the reported rate.

The kernel evaluates fixed-point polynomials for cos(|v|) and sin(|v|)/|v| through degree 20 with the latter equal to one at zero. The checked statement concerns these polynomials. It does not prove an analytic error bound or rule out hidden revolutions between sampled poses. [Generated examples](lean/generate.ts) test a sign flip, a noncommuting rotation, tiny and near-half turns, and rejection of wrong rates.

The predicates clear denominators and compare components with tolerance 10⁻⁸ × (1 + |reported component|) in N or N mm. Clock conversion, object placement, load properties, footprint extraction and the ability of samples to resolve fast motion remain assumptions. The [regressions](../tests/support-certificate.test.ts) change the timestep, displace a single endpoint, translate a full trajectory, alter gravity, mass, inertia, orientation or torque and require rejection while the contact evidence stays unchanged.

### Tipping evidence

The [rotor replay](../docs/MODELING.md#reproduce-a-missed-turn) includes both supported and unsupported pressure locations. For a version 2 sample with `evidence.status` equal to `tipping`, the witness is an ordered segment `edgeXY` with endpoints p and q from the supplied footprint. The [Lean checker](lean/SupportMotion.lean) evaluates two independent conditions.

1. For every vertex t the signed determinant (q − p) × (t − p) is nonnegative. It must be strictly negative for the reported pressure center. The test uses every vertex, so supplying a diagonal or a reversed edge cannot hide a vertex on the wrong side.
2. For the forces reconstructed from recorded motion, the total vertical reaction must be positive. Translate the moment about the reported center C to p by adding (C − p) × F. Add the reconstructed rotational torque and take the dot product with the edge direction. After clearing positive denominators the result must be strictly negative. This sign test uses integer arithmetic with no tolerance, independently of the ordinary residual check.

The theorem `SupportMotion.contactMoment` reduces a contact's contribution about this edge to its signed determinant times normal force. In-plane shear drops out. `SupportMotion.compressiveMoment` proves that a finite sum of such moments for compressive contacts on the supported side cannot be negative. The result excludes equilibrium on that footprint under the sampled demand. Actual fall dynamics, compliance and changes to the contact patch remain outside its scope.

[Regression tests](../tests/support-certificate.test.ts) add a vertex beyond the proposed line and move the underlying load onto or just inside the edge while retaining a reported pressure center just outside it. Even when the discrepancy fits the ordinary 10⁻⁸ N mm tolerance, the sign check rejects the altered evidence.

### Nonpositive normal reactions

For all version 2 samples, [SupportMotion.lean](lean/SupportMotion.lean) requires the exact sign of the reconstructed vertical force to match the sign of the reported value. Component tolerances still apply to magnitudes. This can reject a near-zero value if floating-point rounding changed its sign. The statement is about the recorded samples. Differentiating noisy or widely spaced positions can still misestimate the underlying acceleration.

A `noCompression` sample records the three force components, intrinsic torque and total moment about the vertical projection of the first load center onto the support plane. It has no pressure point or contact polygon. Lean checks the force, angular motion and full moment at this reference, including shear acting above the plane. The theorem `SupportMotion.unilateral` proves that nonnegative contact forces cannot sum to a negative normal reaction and can sum to zero only when each normal force is zero. This finding requires no friction coefficient, although the enclosing friction audit still records one. Adhesion and mechanical restraints are outside this contact model.

Run the [native and Rapier regression](../tests/support-audit.test.ts) from the studio directory.

```sh
TEST_LEAN=1 node --import tsx --test --test-name-pattern='falling trajectory' tests/support-audit.test.ts
```

Both solvers drop a 2 kg box at −64 mm/s² using 1/128 s ticks. The audit evaluates the same sampled trajectory under three assumed gravities. The normal demand is 2 × (−64 − g) / 1000 N.

| Assumed g in mm/s² | Required normal force | Support finding |
| --- | --- | --- |
| −64 | 0 N | Unloaded |
| −32 | −0.064 N | Downward pull required |
| −96 | +0.064 N | Compressive support feasible |

The latter two are hypothetical load calculations. Changing the audit gravity leaves the simulated trajectory intact. A [mixed trajectory test](../tests/support-certificate.test.ts) checks all three signs in one pinned replay and rejects altered force, moment and position readings.

## Generated trajectory sweep

Run from studio after `npm run rigid:build`. Each generated scene goes through the same `tune_ballistic` path as an agent command. The TypeScript harness samples scene parameters and aggregates errors. Rust computes reference trajectories independently of the contact solver. The native solver uses entry timing. Both the native solver and the optional Rapier adapter run at one and four requested substeps per tick.

```sh
npm run -s physics:sweep -- --seed 42 --count 1200 --strict > native.json
npm run -s physics:sweep -- --seed 42 --count 1200 --rapier > comparison.json
```

Use `--start` and `--count` (1–10000) to shard a run. The same seed and zero-based index generate the same inputs at a given commit. Save the extracted fixture to retain it across generator changes. Errors exit nonzero. Accuracy misses appear in `failures` and exit nonzero with `--strict`. Each failure gives the case index, solver group and first mismatching tick when available. `selected` is the zero-based trial chosen by the tuner or null if none passed.

To replay index 1 in an isolated project, run the following commands in a subshell.

```sh
(
  export AGENTIC3D_HOME="$(mktemp -d)"
  npm run -s physics:sweep -- --seed 42 --case 1 --rapier > "$AGENTIC3D_HOME/case.json"
  node -e 'const home=process.env.AGENTIC3D_HOME, f=require(home+"/case.json"); for(const k of ["scene","request"])require("fs").writeFileSync(home+"/"+k+".json",JSON.stringify(f[k]))'
  npm run -s open -- "$AGENTIC3D_HOME/scene.json" >/dev/null
  npm run -s x tune_ballistic - < "$AGENTIC3D_HOME/request.json"
)
```

Each trial checks 48 ticks plus the initial state. Tick rates range from 60 to 240 Hz. Radius, mass, gravity and initial motion vary. Rebounds rotate gravity with the plane to preserve normal loading. Slope cases start from rest. Slide cases start without spin and cross into rolling. The position tolerance is 0.00001 mm. Sliding and slope cases also require velocity and spin errors within 0.00001 mm/s and rad/s respectively. These tight numerical regression limits can exceed the precision available in a single-precision simulation.

The table gives nearest-rank 95th percentiles of each run's largest center error in mm, with 200 cases per row from seed 42. Columns use the requested substep count. Neither internal iteration counts nor wall time are matched.

| Motion | Native 1 | Native 4 | Rapier 1 | Rapier 4 |
| --- | ---: | ---: | ---: | ---: |
| Flight | 2.49e-13 | 2.56e-13 | 0.820 | 0.206 |
| Rebound | 9.24e-14 | 2.48e-13 | 8.98 | 2.89 |
| Sphere slide | 1.48e-12 | 1.79e-12 | 5.66 | 0.322 |
| Cylinder slide | 4.92e-12 | 5.46e-12 | 1.88 | 1.80 |
| Sphere slope | 5.41e-14 | 1.26e-13 | 0.123 | 0.0197 |
| Cylinder slope | 5.03e-12 | 7.51e-12 | 0.578 | 0.974 |

`worstIndex` maximizes the ratio of measured error to tolerance across the checked quantities. Distance percentiles use completed trials only. Check error counts before comparing groups. The native engine explicitly integrates these motion regimes. This sweep measures agreement with ideal single-body formulas. It cannot establish general solver superiority, performance, fidelity to real materials, or accuracy in interacting stacks, vehicles or flight controllers.

## Moving sphere pairs

```sh
npm run -s physics:sweep -- --pairs --count 1200 --strict > pairs.json
npm run -s physics:sweep -- --pairs --rapier --count 1200 > both.json
npm run -s physics:sweep -- --pairs --rapier --case 3 > case.json
```

Use the same replay steps as above with `--pairs` on the extraction command. The index space is separate from the single-body sweep. Each trial evaluates both reciprocal [pair watches](../docs/PHYSICS.md#verify-two-moving-spheres) and records the larger peak error across the two bodies. Failures identify the earliest mismatching body and tick. Tolerances are 0.00001 mm and 0.00001 mm/s.

Seed 42 gave 300 scenes per family. The table reports 95th-percentile peak center error in mm over 48 ticks. The fast group travels three combined radii per tick in relative motion. The offset for misses exceeds the sum of radii by 5–50 percent.

| Encounter | Native 1 | Native 4 | Rapier 1 | Rapier 4 |
| --- | ---: | ---: | ---: | ---: |
| Central | 4.94e-13 | 6.56e-13 | 8.46 | 2.30 |
| Oblique | 6.27e-13 | 8.81e-13 | 54.5 | 11.9 |
| Miss | 4.03e-13 | 5.41e-13 | 0.821 | 0.206 |
| Fast | 3.14e-11 | 2.92e-11 | 2380 | 1290 |

Every native trial passed these idealized checks. Every Rapier trial exceeded at least one tolerance. Gravity integration alone can cause a mismatch even in the miss group. A mismatch does not establish a missed collision. Velocity samples near impact are especially sensitive to differences in collision timing. The comparison covers the two adapters as configured here and excludes friction, stacks and simultaneous impacts.
