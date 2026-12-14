# /// script
# dependencies = ["z3-solver==5.5.0.0"]
# ///
"""Exact real arithmetic obligations for strand contacts and central rigid impacts."""

from z3 import And, Or, Reals, Real, If, SolverFor, sat, unsat


def check(name, hypotheses, claim, expected=unsat):
    solver = SolverFor("QF_NRA")
    solver.set(timeout=10000)
    solver.add(*hypotheses)
    if solver.check() != sat:
        raise RuntimeError(f"{name}: inconsistent or undecided assumptions")
    solver.add(~claim)
    result = solver.check()
    if result != expected:
        raise RuntimeError(
            f"{name}: {result} {solver.model() if result == sat else solver.reason_unknown()}"
        )
    print(name, "proved" if result == unsat else f"counterexample {solver.model()}")


p, q, r, h, gap, scale = Reals("p q r h gap scale")
mass = p * p + q * q + r * r + h * h
check("positive effective inverse mass", [p >= 0, q >= 0, p + q > 0], mass > 0)


# Components along the unit contact normal. A pinned endpoint has weight zero.
def gain(k):
    return (p * (p * k) + r * (r * k)) - (q * (-q * k) + h * (-h * k))


check(
    "frozen contact closes exactly", [gap > 0, mass * scale == gap], gain(scale) == gap
)
check(
    "negative control, half correction",
    [gap > 0, mass * scale == gap],
    gain(scale / 2) == gap,
    sat,
)
old, predicted, corrected = Reals("old predicted corrected")
previous = corrected - (predicted - old)
check(
    "split projection preserves velocity per axis",
    [],
    corrected - previous == predicted - old,
)
a, b, x = Reals("a b x")
# Clear division on the convex interior branch by constraining the minimizer.
y = Real("y")
branch = Or(
    And(a <= 0, y == If(a + 2 * b < 0, 1, 0)),
    And(a > 0, b >= 0, y == 0),
    And(a > 0, b <= -a, y == 1),
    And(a > 0, -a < b, b < 0, a * y == -b),
)
check(
    "edge minimum",
    [0 <= x, x <= 1, branch],
    a * y * y + 2 * b * y <= a * x * x + 2 * b * x,
)
u, v, w, radius = Reals("u v w radius")
# Interval on one axis, with a linear radius taper from the joint to zero.
center = (1 - x) * u + x * v
width = radius * (1 - x)
check(
    "sweep bounds enclose every tapered slice",
    [0 <= x, x <= 1, radius >= 0, w >= center - width, w <= center + width],
    And(Or(w >= u - radius, w >= v), Or(w <= u + radius, w <= v)),
)


def compare_pairs():
    """Test actual production pair detection against exact overlap feasibility."""
    import json
    from pathlib import Path
    from random import Random
    import subprocess

    rng = Random(721)
    cases = []
    for i in range(128):
        strands = [
            [
                [rng.randrange(-8, 9) / 8, rng.randrange(-8, 9) / 8, z]
                for z in (-2, 0, 2)
            ]
            for _ in range(2)
        ]
        if i < 4:
            strands = [
                [[offset, 0, z] for z in (-2, 0, 2)]
                for offset in (0, [0, 0.25, 0.5, 0.75][i])
            ]
        cases.append(dict(strands=strands, radius=0.25))
    run = subprocess.run(
        ["node", "--import", "tsx", "verification/pairs.mjs"],
        cwd=Path(__file__).resolve().parent.parent,
        input=json.dumps(cases),
        capture_output=True,
        text=True,
        check=True,
    )
    results = json.loads(run.stdout)
    s, t = Reals("s t")

    def intersects(case):
        first, second = case["strands"]
        for i in [0, 2]:
            for j in [0, 2]:
                solver = SolverFor("QF_NRA")
                solver.set(timeout=3000)
                solver.add(0 <= s, s <= 1, 0 <= t, t <= 1)
                distance2 = sum(
                    ((1 - s) * a + s * b - ((1 - t) * c + t * d)) ** 2
                    for a, b, c, d in zip(first[1], first[i], second[1], second[j])
                )
                # Match the production squared-gap tolerance. No sweep, determinant
                # or minimizer code is shared with TypeScript.
                solver.add(distance2 < case["radius"] ** 2 * ((2 - s - t) ** 2 - 1e-10))
                verdict = solver.check()
                if verdict == sat:
                    return True
                if verdict != unsat:
                    raise RuntimeError(solver.reason_unknown())
        return False

    for case, detected in zip(cases, results, strict=True):
        if intersects(case) != detected:
            raise AssertionError((case, detected))
    print(
        f"TypeScript matched {len(results)} exact pair decisions ({sum(results)} contacts)"
    )


compare_pairs()

# Isolated, frictionless central impacts between finite positive masses.
# Multiplying through by masses avoids division at the SMT boundary.
ma, mb, va, vb, e, impulse, da, db = Reals("ma mb va vb e impulse da db")
impact = [
    ma > 0,
    mb > 0,
    va < vb,
    e >= 0,
    e <= 1,
    impulse * (ma + mb) == (1 + e) * (vb - va) * ma * mb,
    ma * da == impulse,
    mb * db == -impulse,
]
check(
    "central impact momentum",
    impact,
    ma * (va + da) + mb * (vb + db) == ma * va + mb * vb,
)
check("central impact restitution", impact, (va + da) - (vb + db) == e * (vb - va))
# Prove the energy change identity and bound its sign separately.
energy_delta = ma * ((va + da) ** 2 - va**2) + mb * ((vb + db) ** 2 - vb**2)
check(
    "twice kinetic energy change",
    impact,
    energy_delta == impulse * (2 * (va - vb) + da - db),
)
check("repulsive impulse", impact, impulse >= 0)
check(
    "passive normal response",
    [va < vb, e >= 0, e <= 1, impulse >= 0, va + da - vb - db == e * (vb - va)],
    impulse * (2 * (va - vb) + da - db) <= 0,
)

# Off-center impulse projected onto one principal axis, with angular
# Jacobian j = (arm cross normal) along that axis. Sum over axes for energy.
inertia, j, omega, change = Reals("inertia j omega change")
axis = [inertia > 0, inertia * change == j * impulse]
check(
    "angular impulse per principal axis",
    axis,
    inertia * (omega + change) - inertia * omega == j * impulse,
)
check(
    "rotational energy contribution",
    axis,
    inertia * ((omega + change) ** 2 - omega**2) == impulse * j * (2 * omega + change),
)
# Normal inverse effective mass includes the nonnegative j^2 / inertia
# terms. Work is impulse times the mean of incoming and outgoing speeds.
k, incoming, outgoing = Reals("k incoming outgoing")
normal = [
    k > 0,
    incoming < 0,
    e >= 0,
    e <= 1,
    impulse * k == -(1 + e) * incoming,
    outgoing == incoming + impulse * k,
]
check("off-center normal restitution", normal, outgoing == -e * incoming)
check("passive normal impulse work", normal, impulse * (incoming + outgoing) <= 0)
