# /// script
# dependencies = ["z3-solver==5.5.0.0"]
# ///
"""Exact real arithmetic obligations for strand contacts and central rigid impacts."""

import json
from fractions import Fraction
from itertools import combinations
from math import sqrt, cos, sin, pi, nextafter
from pathlib import Path
from random import Random
import subprocess

from z3 import RealVal, And, Or, Reals, Real, If, SolverFor, sat, unsat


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
inv_a, inv_b = Reals("strandInvA strandInvB")
mass = inv_a*(p*p+r*r) + inv_b*(q*q+h*h)
valid = [inv_a > 0, inv_b > 0, p >= 0, q >= 0, p + q > 0]
check("positive effective inverse mass", valid, mass > 0)


# Components along the unit contact normal. A pinned endpoint has weight zero.
def gain(k):
    return p*(inv_a*p*k) + r*(inv_a*r*k) - q*(-inv_b*q*k) - h*(-inv_b*h*k)


check(
    "frozen contact closes exactly", valid + [gap > 0, mass * scale == gap], gain(scale) == gap
)
check(
    "negative control, half correction",
    valid + [gap > 0, mass * scale == gap],
    gain(scale / 2) == gap,
    sat,
)
check(
    "negative control, ignoring layer mass",
    valid + [gap > 0, (p*p+q*q+r*r+h*h)*scale == gap],
    gain(scale) == gap,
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


def production(script, cases):
    run = subprocess.run(
        ["node", "--import", "tsx", f"verification/{script}.mjs"],
        cwd=Path(__file__).resolve().parent.parent,
        input=json.dumps(cases),
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(run.stdout)


# For a linear trajectory, A = v.v and B = p.v. Completing the square
# certifies that the projected time minimizes squared separation.
A, B, C, u, t0 = Reals("A B C u t0")
check(
    "linear closest approach",
    [A > 0, 0 < t0, t0 < 1, A * t0 == -B, 0 <= u, u <= 1],
    A*u*u + 2*B*u + C >= A*t0*t0 + 2*B*t0 + C,
)


# For a convex quadratic with a first positive root t0, being outside
# on the descending branch is equivalent to being before that root.
check(
    "sphere entry binary search",
    [A > 0, C > 0, t0 > 0, A*t0*t0 + 2*B*t0 + C == 0, A*t0+B <= 0, u >= 0],
    (u < t0) == And(A*u+B < 0, A*u*u + 2*B*u + C > 0),
)


def verify_plane_step():
    """A valid separating plane excludes collision while its gap is positive."""
    d, c, k, speed, step, t = Reals("distance closing curvature speed step t")
    gap_at_t = d - c*t + k*t*t
    start = [d > 0, 0 <= t]
    check("receding plane", start + [c <= 0, k >= 0], gap_at_t > 0)
    check("unreachable plane", start + [c*c < 4*k*d], gap_at_t > 0)
    root = [speed >= 0, speed*speed == c*c - 4*k*d]
    # The two expressions avoid cancellation on opposite signs of c.
    for label, branch in [
        ("closing", [c >= 0, c+speed > 0, step*(c+speed) == 2*d]),
        ("turnaround", [c < 0, k < 0, 2*k*step == c-speed]),
    ]:
        check("plane step " + label, start + root + branch,
              And(step > 0, d - c*step + k*step*step == 0, 2*k*step <= c))
    check("no earlier plane entry", start + [
        step > t, d - c*step + k*step*step == 0, 2*k*step <= c
    ], gap_at_t > 0)


verify_plane_step()


def compare_crossings():
    """Decide the swept inequality directly, without computing stationary points."""
    zero = [0, 0, 0]
    cases = [
        ([3, 0, 0], [-16, 0, 0], [16, 0, 0], 0.5),
        ([-1, 1, 0], [2, 0, 0], zero, 1),
        ([0, 2, 0], [0, -4, 0], [0, 4, 0], 1),
        ([2, 0, 0], zero, zero, 1),
    ]
    rng = Random(914)
    while len(cases) < 160:
        p = [rng.randrange(-16, 17) / 8 for _ in range(3)]
        end = [rng.randrange(-16, 17) / 8 for _ in range(3)]
        if min(sum(x*x for x in point) for point in [p, end]) <= 1:
            continue
        a = [rng.randrange(-32, 33) / 8 for _ in range(3)] if len(cases) % 2 else zero
        v = [y-x-z for x, y, z in zip(p, end, a)]
        cases.append((p, v, a, 1))

    check_entries("sphere", cases)
    cube = [1, 1, 1]
    cases = [
        ([2, 1.75, 0], [-4, 1, 0], [4, 0, 0], 1, cube),
        ([0, 2.25, 0], [0, -1, 0], [0, 1, 0], 1, cube),
        ([4, 0, 0], [-24, 0, 0], [24, 0, 0], 1, cube),
        ([-2, -2, -2], [4, 4, 4], zero, 1, cube),
    ]
    while len(cases) < 160:
        half = [rng.randrange(1, 13) / 8 for _ in range(3)]
        p, end = [[rng.randrange(-24, 25) / 8 for _ in range(3)] for _ in range(2)]
        if min(sum(max(0, abs(x)-h)**2 for x, h in zip(point, half)) for point in [p, end]) <= 1:
            continue
        a = [rng.randrange(-48, 49) / 8 for _ in range(3)] if len(cases) % 2 else zero
        v = [y-x-z for x, y, z in zip(p, end, a)]
        cases.append((p, v, a, 1, half))
    check_entries("sphere-box", cases)

    def box():
        half = [rng.randrange(1, 9) / 8 for _ in range(3)]
        rotation = [rng.randrange(-3, 4) for _ in range(3)] + [2]
        return half, rotation

    cases = []
    for i in range(64):
        p = [-4, rng.randrange(-20, 21)/8, rng.randrange(-20, 21)/8]
        v = [8, rng.randrange(-12, 13)/8, rng.randrange(-12, 13)/8]
        a = [0, rng.randrange(-24, 25)/8, rng.randrange(-24, 25)/8] if i % 2 else zero
        cases.append((p, v, a, box(), box()))
    check_entries("box-box", cases)

    for pair in ["sphere-cylinder", "box-cylinder", "cylinder-cylinder", "skew-prisms"]:
        cases = []
        if pair == "sphere-cylinder":
            cases.extend([
                ([-1, 2, 0], [2, 0, 0], zero, [1, 1], 1),
                ([2, 0, 0], [2, 0, 0], [-8, 0, 0], [1, 1], 0.5),
                ([0, 0, 2.25], [0, 0, -1], [0, 0, 1], [1, 1], 1),
                ([-1, 1.75, 1.5], [2, 0, 0], zero, [1, 1], 1),
            ])
        while len(cases) < 96:
            # X starts and ends beyond the largest combined extent.
            p = [-3, rng.randrange(-16, 17)/8, rng.randrange(-16, 17)/8]
            a = [rng.randrange(-32, 33)/8 for _ in range(3)] if len(cases) % 2 else zero
            v = [6-a[0], rng.randrange(-8,9)/8-a[1], rng.randrange(-8,9)/8-a[2]]
            r, h, x, y, z = [rng.randrange(2, 10)/8 for _ in range(5)]
            other = {"sphere-cylinder": x, "box-cylinder": [x,y,z], "cylinder-cylinder": [x,z], "skew-prisms": [x,z]}[pair]
            cases.append((p, v, a, [r,h], other))
        check_entries(pair, cases)

    cases = []
    for i in range(64):
        p = [-4, rng.randrange(-20, 21)/8, rng.randrange(-20, 21)/8]
        a = [rng.randrange(-32, 33)/8 for _ in range(3)] if i % 2 else zero
        v = [8-a[0], rng.randrange(-8, 9)/8-a[1], rng.randrange(-8, 9)/8-a[2]]
        cylinder = [rng.randrange(2, 10)/8 for _ in range(2)]
        tilted = box()
        while any(abs(row[2]) == sum(k*k for k in tilted[1]) for row, _ in box_planes(tilted)):
            tilted = box()
        cases.append((p, v, a, cylinder, tilted))
    check_entries("oblique", cases)


def perpendicular_prisms(coords, first, second):
    # The first axis is Y and the second is Z. Choose a common X.
    # At that X the closest permitted Y and Z to each prism axis are
    # independent, so clamp them against the other cylinder's caps.
    x, y, z = coords
    r, h = map(RealVal, first)
    s, k = map(RealVal, second)
    common = Real("common_x")
    def section(dx, distance, cap, radius):
        offset = If(distance > cap, distance-cap, If(distance < -cap, -distance-cap, 0))
        # Reflect about X=0 and Y=0. Use rationalized edge normals for
        # the 16 first-quadrant edges of the inscribed 64-gon.
        extent = radius * RealVal(cos(pi/64))
        return And(*[sign*dx*RealVal(cos(angle)) + offset*RealVal(sin(angle)) <= extent
                     for i in range(16) for angle in [(2*i+1)*pi/64] for sign in [-1, 1]])
    return And(section(common-x, z, k, r), section(common, y, h, s))


def cylinder_contact(shape, coords, cylinder, other):
    x, y, z = coords
    r, h = map(RealVal, cylinder)

    def excess(q, extent):
        return If(q > extent, q-extent, If(q < -extent, -q-extent, 0))

    if shape == "sphere-cylinder":
        # With axial excess d, the available squared horizontal reach is
        # s = R² - d². Eliminate sqrt(s) only when both sides are positive.
        s = RealVal(other)**2 - excess(z,h)**2
        diff = x*x + y*y - r*r - s
        return And(s >= 0, Or(diff <= 0, diff*diff <= 4*r*r*s))
    if shape == "box-cylinder":
        w, d, height = map(RealVal, other)
        return And(excess(z,h) <= height, excess(x,w)**2 + excess(y,d)**2 <= r*r)
    radius, height = map(RealVal, other)
    return And(excess(z,h) <= height, x*x+y*y <= (r+radius)**2)


def box_planes(box):
    # Apply the inverse rotation with integer quaternion coefficients. Keep
    # the norm squared on the right to avoid any square root or rounding.
    half, (x, y, z, w) = box
    scale = x*x + y*y + z*z + w*w
    rows = [
        [scale-2*(y*y+z*z), 2*(x*y+w*z), 2*(x*z-w*y)],
        [2*(x*y-w*z), scale-2*(x*x+z*z), 2*(y*z+w*x)],
        [2*(x*z+w*y), 2*(y*z-w*x), scale-2*(x*x+y*y)],
    ]
    return [(row, scale*h) for row, h in zip(rows, half)]


def inside_box(point, box):
    return And(*[sum(k*q for k, q in zip(row, point))*sign <= h
                 for row, h in box_planes(box) for sign in [-1, 1]])


def oblique_contact(coords, cylinder, box):
    # Eliminate Z from the six box planes and the two cap planes.
    # Each pair of lower and upper bounds gives one XY half-plane.
    radius, height = map(RealVal, cylinder)
    planes = box_planes(box)
    above, below, flat = [], [], []
    above.append((0, 0, 1, height))
    below.append((0, 0, -1, height))
    for row, limit in planes:
        for sign in [-1, 1]:
            x, y, z = [k*sign for k in row]
            bound = RealVal(limit) + sum(sign*k*q for k, q in zip(row, coords))
            (above if z > 0 else below if z < 0 else flat).append((x, y, z, bound))
    for x, y, z, b in above:
        for i, j, k, c in below:
            flat.append((z*i-k*x, z*j-k*y, 0, z*c-k*b))

    # The projected polygon exists iff the Z intervals overlap.
    # Its closest point to the origin is either the origin, a projection
    # onto one bounding line or a vertex supported by two normals.
    reach = height + sum(RealVal(h)*abs(row[2]) for (row, _), h in zip(planes, box[0])) / sum(k*k for k in box[1])
    tests = [coords[2] <= reach, -coords[2] <= reach]
    for x, y, _, b in flat:
        tests.append(Or(b >= 0, b*b <= radius*radius*(x*x+y*y)))
    for (x, y, _, b), (i, j, _, c) in combinations(flat, 2):
        det = x*j-y*i
        if not det:
            continue
        # Cramer's rule. Test the corner only if its negative belongs
        # to the positive cone of both outward normals.
        px, py = b*j-c*y, c*x-b*i
        tests.append(Or(px*j-py*i > 0, x*py-y*px > 0,
                        px*px+py*py <= radius*radius*det*det))
    return And(*tests)


def sphere_box_contact(coords, half, radius):
    # Exact distance to the closed box, independent of root finding and feature intervals.
    offsets = [If(x > h, x-h, If(x < -h, x+h, 0))
               for x, h in zip(coords, map(RealVal, half))]
    return sum(x*x for x in offsets) <= RealVal(radius)**2


def possible_until(contact, limit):
    solver = SolverFor("QF_NRA")
    solver.set(timeout=3000)
    solver.add(0 <= u, u <= limit, contact)
    result = solver.check()
    if result not in (sat, unsat):
        raise RuntimeError(solver.reason_unknown())
    return result == sat


def sphere_triangle(coords, triangle, radius):
    # Minimize squared distance on the closed barycentric simplex. Eliminate
    # both weights analytically to keep the nonlinear query univariate.
    def dot(x, y):
        return sum(i*j for i, j in zip(x, y))

    def delta(x, y):
        return [i-j for i, j in zip(x, y)]

    vertices = [list(map(RealVal, point)) for point in triangle]
    residuals = [delta(coords, point) for point in vertices]
    gaps = [dot(d, d) - RealVal(radius)**2 for d in residuals]
    tests = [gap <= 0 for gap in gaps]
    for i, j in combinations(range(3), 2):
        side = delta(vertices[j], vertices[i])
        length2 = dot(side, side)
        weight = dot(side, residuals[i])
        tests.append(And(weight >= 0, weight <= length2, gaps[i]*length2 <= weight*weight))

    # Solve the two normal equations for the interior minimum, clearing
    # the positive Gram determinant of each nondegenerate test triangle.
    ab, ac = [delta(p, vertices[0]) for p in vertices[1:]]
    aa, bb, cross = dot(ab, ab), dot(ac, ac), dot(ab, ac)
    det = aa*bb - cross*cross
    d, e = dot(ab, residuals[0]), dot(ac, residuals[0])
    b, c = bb*d - cross*e, aa*e - cross*d
    tests.append(And(det > 0, b >= 0, c >= 0, b+c <= det, gaps[0]*det <= b*d+c*e))
    return Or(*tests)


def mesh_contact(shape, coords, triangles, solid):
    # Ask for a witness on a finite triangle independently of the engine's
    # time intervals, root searches and spatial index.
    b, c = Reals("mesh_b mesh_c")
    half, quaternion = solid
    if shape == "mesh-sphere":
        return Or(*[sphere_triangle(coords, face, half[0]) for face in triangles])
    norm2 = sum(k*k for k in quaternion)
    def intersects(triangle):
        relative = [RealVal(x) + b*RealVal(y-x) + c*RealVal(z-x) - center
                    for (x, y, z), center in zip(zip(*triangle), coords)]
        if shape == "mesh-box":
            return inside_box(relative, solid)
        # Independently describe the 64-gon by its side half-spaces.
        x, y, z = [sum(k*q for k, q in zip(row, relative))
                   for row, _ in box_planes(solid)]
        h = RealVal(half[2])*norm2
        apothem = RealVal(cos(pi/64))*RealVal(half[0])*norm2
        return And(z >= -h, z <= h, *[
            x*RealVal(cos(angle)) + y*RealVal(sin(angle)) <= apothem
            for i in range(64) for angle in [(2*i+1)*pi/64]
        ])

    return And(b >= 0, c >= 0, b+c <= 1, Or(*map(intersects, triangles)))


def compare_mesh_crossings():
    rng = Random(8127)
    zero = [0, 0, 0]
    unit = ([1, 1, 1], [0, 0, 0, 1])
    panel = [[[-1,-1,0], [1,-1,0], [1,1,0]], [[-1,-1,0], [1,1,0], [-1,1,0]]]
    # Two distant surfaces in reverse travel order force a tree split.
    layers = [[[x+i, y, z] for x, y, _ in face]
              for z in [-1, 1] for i in [-4, 0, 4] for face in panel]
    for shape in ("mesh-sphere", "mesh-box", "mesh-cylinder"):
        cases = [
            ([0,0,4], [0,0,-8], zero, layers, unit),
            ([2.5,0,4], [0,0,-8], zero, layers, unit),
            ([0,0,1.25], [0,0,-1], [0,0,1], panel, unit),
            ([0,0,1.125], [0,0,-1], [0,0,1], panel, unit),
            ([1.875,0,1.0625], [0.25,0,-0.25], zero, panel, unit),
            ([1.96875,0,1.0625], [0.25,0,-0.25], zero, panel, unit),
        ]
        while len(cases) < 64:
            # Dyadic coordinates, with both endpoints clear along Z
            # even for the largest rotated body and steepest triangle.
            def offset():
                return rng.randrange(-16, 17)/8
            face = [[-1,-1,offset()], [1,-1,offset()], [offset(),1,offset()]]
            p = [offset(), offset(), 4]
            a = [offset(), offset(), offset()] if len(cases) % 2 else zero
            v = [offset()-a[0], offset()-a[1], -8-a[2]]
            r, h = rng.randrange(2,9)/8, rng.randrange(2,9)/8
            half = [r, r, r if shape == "mesh-sphere" else h]
            rotation = [rng.randrange(-3,4) for _ in range(3)] + [2]
            cases.append((p, v, a, [face], (half, rotation)))
        # The first path enters at 1/4. The second passes through a gap.
        check_entries(shape, cases, controls={0: [None, 0.15, 0.65], 1: [0.5]})


def matches_entry(contact, time):
    if time is None:
        return not possible_until(contact, 1)
    eps = RealVal("0.0000001")
    return (0 < time < 1
            and not possible_until(contact, RealVal(time) - eps)
            and possible_until(And(contact, u <= 1), RealVal(time) + eps))


def check_entries(shape, cases, controls=None):
    results = production("crossings", dict(shape=shape, cases=cases))
    for index, (case, time) in enumerate(zip(cases, results, strict=True)):
        p, v, a, *geometry = case
        coords = [RealVal(x) + u*RealVal(y) + u*u*RealVal(z) for x, y, z in zip(p, v, a)]
        if shape.startswith("mesh-"):
            contact = mesh_contact(shape, coords, *geometry)
        elif shape == "oblique":
            contact = oblique_contact(coords, *geometry)
        elif shape == "skew-prisms":
            contact = perpendicular_prisms(coords, *geometry)
        elif shape.endswith("-cylinder"):
            contact = cylinder_contact(shape, coords, *geometry)
        elif shape == "box-box":
            # Ask for a common point in both solids, independent of the
            # production separating-axis projections and candidate times.
            point = Reals("px py pz")
            relative = [x-c for x, c in zip(point, coords)]
            contact = And(inside_box(relative, geometry[0]), inside_box(point, geometry[1]))
        else:
            radius, *bounds = geometry
            contact = (sphere_box_contact(coords, bounds[0], radius) if bounds
                       else sum(x*x for x in coords) <= RealVal(radius)**2)

        if not matches_entry(contact, time):
            raise AssertionError(("missed crossing" if time is None else "wrong first crossing", case, time))
        for wrong in (controls or {}).get(index, []):
            if matches_entry(contact, wrong):
                raise AssertionError(("accepted incorrect crossing", shape, case, wrong))
    hits = sum(t is not None for t in results)
    print(f"TypeScript matched {len(results)} exact {shape} swept decisions ({hits} entries within 1e-7)")


compare_crossings()
compare_mesh_crossings()


def compare_cast_order():
    # Place the competing face on either side of a grazing edge. Only the
    # fixture generator uses a square root. Z3 sees the actual decimal inputs.
    cases = []
    for axis in range(3):
        for sign in (-1, 1):
            def xyz(x, y):
                point = [sign*x, y, 0]
                return point[axis:] + point[:axis]

            for y in (4.99, 4.999, 4.99999, 4.9999999):
                edge = 7 - sqrt(4-(y-3)**2)
                for lead in (-1e-7, 0, 1e-7):
                    boxes = dict(edge=xyz(0, 0), face=xyz(edge-5-lead, y))
                    if not lead:
                        boxes["face"] = boxes["edge"]
                    query = dict(origin=xyz(-10, y), direction=xyz(1, 0),
                                 maxDistance=20, shape=dict(type="sphere", radius=2))
                    cases.append(dict(centers=boxes, query=query))
                    # The capsule segment lies along the unused box axis, entirely
                    # inside that slab. Its closest distance equals the center's.
                    rotation = [[0, 0, 0], [-90, 0, 0], [0, 90, 0]][axis]
                    capsule = dict(type="capsule", radius=2, halfSegment=1, rotation=rotation)
                    cases.append(dict(centers=boxes, query=dict(query, shape=capsule)))
    hits = production("cast-order", cases)
    ties = 0
    for case, hit in zip(cases, hits, strict=True):
        boxes, query = case["centers"], case["query"]
        bounds, order = hit["bounds"], hit["order"]
        lower, upper = RealVal(bounds["lowerMm"]), RealVal(bounds["upperMm"])
        if not 0 < bounds["lowerMm"] <= bounds["upperMm"] <= query["maxDistance"]:
            raise AssertionError(("invalid interval", case, hit))
        tied = boxes["edge"] == boxes["face"]
        ties += tied
        if order["status"] != ("ambiguous" if tied else "first") or order["others"] != 1:
            raise AssertionError(("unexpected ordering", case, hit))
        for name, center in boxes.items():
            coords = [RealVal(p) - RealVal(c) + u*d for p, c, d in
                      zip(query["origin"], center, query["direction"])]
            contact = sphere_box_contact(coords, [3]*3, query["shape"]["radius"])
            expected = tied or name == hit["body"]
            if possible_until(contact, lower) or possible_until(contact, upper) != expected:
                raise AssertionError(("wrong first collider", case, hit))
    print(f"TypeScript matched {len(hits)} exact cast orders including {ties} ties")


compare_cast_order()


def exact_binary(value):
    return RealVal(str(Fraction(value)))


def check_boundary(case, hit, contact):
    limit = case["query"]["maxDistance"]
    if hit is None:
        if possible_until(contact, exact_binary(limit)):
            raise AssertionError(("missed boundary", case))
    else:
        t = hit["distance"]
        if (not 0 < t <= limit or hit["initialContact"]
                or possible_until(contact, exact_binary(nextafter(t, 0)))
                or not possible_until(contact, exact_binary(t))):
            raise AssertionError(("incorrect entry boundary", case, hit))


def compare_sphere_boundary():
    cases = []
    for sign in (-1, 1):
        for power in (26, 30, 48, 90, 200):
            y = 2.0**-power
            for direction, limit in [
                ([sign, 0, 0], 10), ([-sign, 0, 0], 10),
                ([0, 1, 0], 10), ([0, -1, 0], y),
                ([0, -1, 0], nextafter(y, 0)), ([0, -1, 0], 10),
            ]:
                query = dict(origin=[5*sign, y, 0], direction=direction,
                             maxDistance=limit, shape=dict(type="sphere", radius=2))
                cases.append(dict(centers=dict(ball=[0, 0, 0]), target="sphere", query=query))
    hits = production("cast-order", cases)
    for case, hit in zip(cases, hits, strict=True):
        q = case["query"]
        coords = [exact_binary(x) + u*d for x, d in zip(q["origin"], q["direction"])]
        contact = sum(x*x for x in coords) <= 25
        check_boundary(case, hit, contact)
    print(f"TypeScript matched {len(hits)} sphere boundaries at binary64 resolution")


compare_sphere_boundary()


def compare_box_boundary():
    cases = []
    for axis in range(3):
        for sx in (-1, 1):
            for sy in (-1, 1):
                def xyz(x, y):
                    p = [sx*x, sy*y, 0]
                    return p[axis:] + p[:axis]

                def add(x, y, dx, dy, limit):
                    query = dict(origin=xyz(x, y), direction=xyz(dx, dy), maxDistance=limit,
                                 shape=dict(type="box", halfExtents=[2, 2, 2]))
                    cases.append(dict(centers=dict(body=[0, 0, 0]), query=query))

                for step in (-1, 0, 1):
                    add(-7, 3 + step*2.0**-51, 1, 1, 8)
                    add(-10, 5 + step*2.0**-50, 1, 0, 10)
                    add(-10, 0, 1, 0, 5 + step*2.0**-50)
                for direction in (-1, 1):
                    add(5 + 2.0**-50, 0, direction, 0, 10)
    hits = production("cast-order", cases)
    for case, hit in zip(cases, hits, strict=True):
        # Ask for a point inside both boxes at any allowed time. Use
        # binary64 normalization as in the live query for diagonal paths.
        q = case["query"]
        scale = exact_binary(1 / sqrt(sum(d*d for d in q["direction"])))
        center = [exact_binary(x) + u*d*scale for x, d in zip(q["origin"], q["direction"])]
        point = Reals("bx by bz")
        contact = And(*[And(-3 <= p, p <= 3, c-2 <= p, p <= c+2)
                        for p, c in zip(point, center)])
        check_boundary(case, hit, contact)
    print(f"TypeScript matched {len(hits)} aligned box boundaries at binary64 resolution")


compare_box_boundary()


def compare_rotated_boundary():
    cases = []
    for axis in range(3):
        for angle in (15, -30, 45, 78):
            for sign in (-1, 1):
                for step in (-1, 0, 1):
                    origin, direction, rotation = [0]*3, [0]*3, [0]*3
                    rotation[axis] = angle
                    origin[axis] = 5 + step*2.0**-50
                    origin[(axis+1)%3] = -10*sign
                    direction[(axis+1)%3] = sign
                    query = dict(origin=origin, direction=direction, maxDistance=20,
                                 shape=dict(type="box", halfExtents=[2]*3, rotation=rotation))
                    cases.append(dict(centers=dict(body=[0]*3), query=query, includeBasis=True))
    results = production("cast-order", cases)
    # A point inside the probe has three bounded local coordinates.
    # Test target membership directly, without projecting any separating axes.
    local = Reals("localX localY localZ")
    for case, result in zip(cases, results, strict=True):
        query = case["query"]
        constraints = [And(-2 <= x, x <= 2) for x in local]
        for i in range(3):
            point = exact_binary(query["origin"][i]) + u*query["direction"][i]
            point += sum(x*exact_binary(row[i]) for x, row in zip(local, result["basis"]))
            constraints.append(And(-3 <= point, point <= 3))
        check_boundary(case, result["hit"], And(*constraints))
    print(f"TypeScript matched {len(results)} rotated box grazing boundaries at binary64 resolution")


compare_rotated_boundary()


def compare_rounded_boundary():
    # Three representations of a radius-three offset from an aligned box.
    # The last one reverses the roles of sphere and box.
    cases = []
    for target, probe, margin, half in [
        ("box", dict(type="box", halfExtents=[1, 1, 1]), 3, 4),
        ("box", dict(type="sphere", radius=3), 0, 3),
        ("sphere", dict(type="box", halfExtents=[1, 1, 1]), 0, 1),
    ]:
        for axis in range(3):
            for sign in (-1, 1):
                def xyz(x, y, z):
                    p = [sign*x, y, z]
                    return p[axis:] + p[:axis]

                def add(origin, direction, limit):
                    query = dict(origin=origin, direction=direction, maxDistance=limit,
                                 shape=probe, margin=margin)
                    cases.append(dict(centers=dict(body=[0, 0, 0]), query=query,
                                      target=target, half=half))

                def adjacent(x):
                    return (nextafter(x, 0), x, nextafter(x, float("inf")))

                for z in adjacent(half+1):
                    # The offsets at the corner tangent are (2,-2,1).
                    add(xyz(half+1, -half-3, z), xyz(1, 1, 0), 4)
                for y in adjacent(half+3):
                    add(xyz(-half-6, y, 0), xyz(1, 0, 0), 12)
                for limit in adjacent(3):
                    add(xyz(-half-6, 0, 0), xyz(1, 0, 0), limit)
                for dx in (-1, 1):
                    add(xyz(nextafter(half+3, float("inf")), 0, 0), xyz(dx, 0, 0), 12)
    hits = production("cast-order", cases)
    for case, hit in zip(cases, hits, strict=True):
        q = case["query"]
        scale = exact_binary(1 / sqrt(sum(d*d for d in q["direction"])))
        coords = [exact_binary(x) + u*d*scale for x, d in zip(q["origin"], q["direction"])]
        contact = sphere_box_contact(coords, [case["half"]]*3, 3)
        check_boundary(case, hit, contact)
    print(f"TypeScript matched {len(hits)} rounded box boundaries at binary64 resolution")


compare_rounded_boundary()


def compare_pairs():
    """Test actual production pair detection against exact overlap feasibility."""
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
        cases.append(dict(strands=strands, radii=[0.25, 0.25]))
        widths = [0.125, 0.375] if i % 2 else [0.5, 0.0625]
        cases.append(dict(strands=strands, radii=widths))
    results = production("pairs", cases)
    s, t = Reals("s t")

    def point(strands, link, u):
        strand = strands[link // 2]
        return [
            (1 - u) * Fraction(x) + u * Fraction(y)
            for x, y in zip(strand[1], strand[2 * (link % 2)])
        ]

    def count_links(case, maximum):
        count = 0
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
                ra, rb = case["radii"]
                deficit = (ra * (1 - s) + rb * (1 - t)) ** 2 - distance2
                solver.add(deficit > min(ra, rb) ** 2 * 1e-10)
                verdict = solver.check()
                if verdict == unsat:
                    continue
                if verdict != sat:
                    raise RuntimeError(solver.reason_unknown())
                count += 1
                # No point on any link pair may exceed the reported maximum.
                solver.add(deficit > RealVal(str(Fraction(maximum))) + RealVal("1e-12"))
                if solver.check() != unsat:
                    raise AssertionError(("unbounded residual", case, maximum))
        return count

    for case, report in zip(cases, results, strict=True):
        maximum = report["maxSquaredDeficitMm2"]
        count = count_links(case, maximum)
        if count != report["overlappingLinks"] or bool(count) != report["detected"]:
            raise AssertionError((case, report))
        if count:
            witness = report["worstOverlap"]
            x, y = Fraction(witness["s"]), Fraction(witness["t"])
            first, second = witness["firstLink"], witness["secondLink"]
            if not (0 <= x <= 1 and 0 <= y <= 1 and {first // 2, second // 2} == {0, 1}):
                raise AssertionError(witness)
            a = point(case["strands"], first, x)
            b = point(case["strands"], second, y)
            d2 = sum((u - v) ** 2 for u, v in zip(a, b))
            width = Fraction(case["radii"][first // 2]) * (1 - x)
            width += Fraction(case["radii"][second // 2]) * (1 - y)
            if abs(width**2 - d2 - Fraction(maximum)) > Fraction(1, 10**12):
                raise AssertionError((case, report))
            if abs(float(width) - float(d2)**0.5 - witness["depthMm"]) > 1e-10:
                raise AssertionError((case, report))
        elif maximum or "worstOverlap" in report:
            raise AssertionError(report)
    hits = sum(row["detected"] for row in results)
    print(f"TypeScript matched {len(results)} exact pair decisions ({hits} contacts), link counts and residual bounds")


compare_pairs()

def compare_strand_sweeps():
    """Cross perpendicular links between clear endpoints, or pass beside the tip."""
    rng = Random(218)
    cases = []
    for i in range(48):
        # For negative link coordinates the other half tapers toward its
        # pinned root. Only the positive halves can touch in these fixtures.
        x = (rng.randrange(6, 13) if i % 3 else 21) / 16
        y = rng.randrange(6, 13) / 16
        start = rng.randrange(4, 25) / 8
        end = -rng.randrange(4, 25) / 8
        cases.append(dict(
            strands=[
                [[k-x, 0, start] for k in (-1, 0, 1)],
                [[0, k-y, 0] for k in (-1, 0, 1)],
            ],
            radii=[0.125, 0.0625 if i % 2 else 0.125],
            masses=[2**((i % 5)-2), 2**(2-(i % 5))],
            end=end,
        ))
    # Reverse the first strand to put its moving root at the crossing.
    # Link geometry stays identical, but the root cannot take an impulse.
    cases += [dict(case, pinned=True, strands=[case["strands"][0][::-1], case["strands"][1]])
              for case in cases]
    reports = production("pairs", cases)
    s, t, u = Reals("strandS strandT strandTime")
    hits = 0
    for case, report in zip(cases, reports, strict=True):
        first, second = case["strands"]
        ra, rb = case["radii"]
        z = (1-u)*first[1][2] + u*case["end"]
        d2 = (s+first[1][0])**2 + (t+second[1][1])**2 + z*z
        deficit = (ra*(1-s)+rb*(1-t))**2 - d2

        def possible(limit):
            solver = SolverFor("QF_NRA")
            solver.set(timeout=3000)
            solver.add(0 <= s, s <= 1, 0 <= t, t <= 1, 0 <= u, u <= limit)
            solver.add(deficit > min(ra, rb)**2 * 1e-10)
            result = solver.check()
            if result not in (sat, unsat):
                raise RuntimeError(solver.reason_unknown())
            return result == sat

        time = report["firstSweepFraction"]
        if report["sweepLimitHits"] or possible(1) != (time is not None):
            raise AssertionError((case, report))
        pinned = case.get("pinned", False)
        speed = Fraction(case["end"]) - Fraction(first[1][2])
        outgoing = list(map(Fraction, report["velocity"]))
        ma, mb = map(Fraction, case["masses"])
        weights = [ma]*6 + [mb]*6
        momentum = [m*v for m,v in zip(weights, outgoing, strict=True)]
        if time is not None:
            # The time bracket is checked separately. Evaluate the unit
            # normal at the returned sample, which can lie just inside.
            # Interior stationary point of the squared gap at first touch.
            # Recover the witness without using the production search.
            nz2 = 1 - ra**2 - rb**2
            width = (ra*(1+first[1][0])+rb*(1+second[1][1]))/nz2
            x = -first[1][0] - ra*width
            y = -second[1][1] - rb*width
            z_hit = first[1][2] + time * speed
            length = sqrt((ra*width)**2 + (rb*width)**2 + z_hit**2)
            normal = (-ra*width/length, rb*width/length, z_hit/length)
            factors = (1-x, 0 if pinned else x, y-1, -y)
            effective = sum(f*f/m for f,m in zip(factors, weights[::3], strict=True))
            impulse = -speed * normal[2] / effective
            for index, value in enumerate(outgoing):
                initial = speed if index in (2, 5) else 0
                change = factors[index//3]*impulse*normal[index%3]/weights[index]
                if abs(value-initial-change) > 1e-10:
                    raise AssertionError(("strand velocity", index, case, report))
        for axis in range(3):
            expected = 2 * ma * speed if axis == 2 else 0
            if pinned and time is not None:
                expected -= x*impulse*normal[axis]
            if abs(sum(momentum[axis::3]) - expected) > (1e-10 if pinned else 1e-12):
                raise AssertionError(("strand momentum", case, report))
        loss = 2 * ma * speed**2 - sum(p*v for p,v in zip(momentum, outgoing, strict=True))
        if time is not None and pinned:
            loss += -2*impulse*x*speed*normal[2]
        if (time is None and loss != 0) or (time is not None and loss <= 0):
            raise AssertionError(("strand kinetic energy", case, report))
        if time is not None:
            hits += 1
            upper = RealVal(str(Fraction(time)))
            if possible(upper - RealVal("1e-7")) or not possible(upper):
                raise AssertionError((case, report))
    print(f"TypeScript matched {len(cases)} exact moving strand decisions ({hits} entries within 1e-7)")


compare_strand_sweeps()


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

# A pair of contact rows on one principal axis. Each contributes angular
# impulse arm_i * load_i. The same reduction applies to additional rows.
arm1, arm2, load1, load2, dw1, dw2 = Reals("arm1 arm2 load1 load2 dw1 dw2")
rows = [inertia > 0, inertia * dw1 == arm1 * load1, inertia * dw2 == arm2 * load2]
net = arm1 * load1 + arm2 * load2
check(
    "two-point angular impulse",
    rows,
    inertia * (omega + dw1 + dw2) - inertia * omega == net,
)
# Use the proved total angular impulse as a lemma, independent of row count.
total = Real("total")
check(
    "combined angular work",
    [inertia > 0, inertia * change == total],
    inertia * ((omega + change) ** 2 - omega**2) == total * (2 * omega + change),
)
# Combining two admissible tangent impulses in a common orthonormal
# tangent plane preserves the Coulomb bound. l1 and l2 are friction budgets.
tx, ty, ux, uy, l1, l2 = Reals("tx ty ux uy l1 l2")
length1 = tx**2 + ty**2
length2 = ux**2 + uy**2
dot = tx * ux + ty * uy
check(
    "tangent plane identity", [], dot**2 + (tx * uy - ty * ux) ** 2 == length1 * length2
)
check(
    "sum of tangent impulses",
    [],
    (tx + ux) ** 2 + (ty + uy) ** 2 == length1 + length2 + 2 * dot,
)
sq1, sq2, dot12 = Reals("sq1 sq2 dot12")
check(
    "combined friction bound",
    [
        l1 >= 0,
        l2 >= 0,
        sq1 >= 0,
        sq2 >= 0,
        sq1 <= l1 * l1,
        sq2 <= l2 * l2,
        dot12**2 <= sq1 * sq2,
    ],
    sq1 + sq2 + 2 * dot12 <= (l1 + l2) ** 2,
)
# At a complementarity solution, loaded points reach their target.
# Unloaded points can exceed it without doing impulse work.
target = If(incoming < 0, -e * incoming, 0)
unilateral = [
    impulse >= 0,
    e >= 0,
    e <= 1,
    outgoing >= target,
    impulse * (outgoing - target) == 0,
]
passive = impulse * (incoming + outgoing) <= 0
check("passive incoming normal work", unilateral + [incoming <= 0], passive)
# Other rows may arrest an initially separating contact. Its own
# impulse can do positive work, even if the complete group loses energy.
check(
    "negative control, pointwise passivity without approach", unilateral, passive, sat
)

# Inside this sufficient bound the solver can omit the length and clamp.
budget = Real("budget")
check(
    "unclamped tangent shortcut",
    [If(tx >= 0, tx, -tx) + If(ty >= 0, ty, -ty) < budget],
    tx * tx + ty * ty < budget * budget,
)
check(
    "release at zero load",
    [budget == 0, tx * tx + ty * ty <= budget * budget],
    And(tx == 0, ty == 0),
)

# An isolated normal row has a convex quadratic objective proportional
# to squared distance from its unconstrained optimum, with all other rows
# held fixed. A relaxed coordinate step followed by clamping is descent.
old_load, optimum, omega_row = Reals("old_load optimum omega_row")
trial = old_load + omega_row * (optimum - old_load)
updated = If(trial < 0, 0, trial)
valid = [old_load >= 0, omega_row > 0, omega_row < 2]
check("relaxed normal row remains feasible", valid, updated >= 0)
check(
    "relaxed normal row decreases local objective",
    valid + [updated != old_load],
    (updated - optimum) ** 2 < (old_load - optimum) ** 2,
)
check(
    "negative control, excessive relaxation",
    [old_load >= 0, omega_row == 3],
    (updated - optimum) ** 2 <= (old_load - optimum) ** 2,
    sat,
)

# One sphere strikes a touching row of identical spheres. Assume
# simultaneous contact, elastic separation at the first contact and
# zero relative normal speed between all followers.
count, leader, follower, speed = Reals("count leader follower speed")
chain = [
    count >= 2,
    speed > 0,
    leader + (count - 1) * follower == speed,
    follower - leader == speed,
]
check("elastic chain follower speed", chain, count * follower == 2 * speed)
check(
    "elastic chain kinetic energy",
    chain,
    leader**2 + (count - 1) * follower**2 == speed**2,
)

# Two frictionless rows share a light middle mass. Unit outer masses and
# inverse center mass k give the effective inverse mass matrix
# [[1+k,-k],[-k,1+k]]. Its determinant stays positive for all k > 0.
middle_inv, p_left, p_right = Reals("middle_inv p_left p_right")
check(
    "two-row determinant", [middle_inv > 0], (1 + middle_inv) ** 2 - middle_inv**2 > 0
)
middle_out = middle_inv * (p_left - p_right)
left_out = speed - p_left
right_out = p_right
block = [
    speed > 0,
    middle_inv > 0,
    middle_out - left_out == speed,
    right_out == middle_out,
]
check(
    "unequal mass block impulses are compressive", block, And(p_left >= 0, p_right >= 0)
)
check(
    "unequal mass common speed",
    block,
    (2 * middle_inv + 1) * right_out == 2 * middle_inv * speed,
)
check(
    "unequal mass elastic kinetic energy",
    block,
    middle_inv * (left_out**2 + right_out**2 - speed**2) + middle_out**2 == 0,
)

# A nonnegative impulse and nonnegative separating slack must be
# complementary at each point. A zero total work against slack certifies
# this for both rows. Opposing moving walls can make feasibility impossible.
s1, s2 = Reals("s1 s2")
check(
    "two-row complementary slackness",
    [p_left >= 0, p_right >= 0, s1 >= 0, s2 >= 0, p_left * s1 + p_right * s2 == 0],
    And(p_left * s1 == 0, p_right * s2 == 0),
)
check(
    "opposing supports cannot both separate",
    [speed > 0],
    ~And(follower >= speed, follower <= -speed),
)

# One sparse Cholesky pivot with two remaining neighbors. Parameterize
# the pivot as l² and its column below the diagonal as [l*m, l*n].
# Subtracting the column outer product must include the off-diagonal
# fill term even if the two neighbors were originally independent.
l, m, n, d1, d2, cross = Reals("l m n d1 d2 cross")
x0, x1, x2, rhs0 = Reals("x0 x1 x2 rhs0")
quadratic = (
    (l * x0) ** 2
    + 2 * l * x0 * (m * x1 + n * x2)
    + d1 * x1**2
    + 2 * cross * x1 * x2
    + d2 * x2**2
)


def reduced(coupling):
    return (
        (l * x0 + m * x1 + n * x2) ** 2
        + (d1 - m * m) * x1 * x1
        + 2 * coupling * x1 * x2
        + (d2 - n * n) * x2 * x2
    )


check(
    "sparse pivot preserves quadratic form",
    [l > 0],
    quadratic == reduced(cross - m * n),
)
check(
    "negative control, missing fill",
    [l > 0, cross == 0],
    quadratic == reduced(cross),
    sat,
)
# Substitution in the original neighboring equation gives the same
# reduced right-hand side as the forward triangular solve.
check(
    "sparse forward elimination",
    [l > 0, l * x0 + m * x1 + n * x2 == rhs0],
    l * m * x0 + d1 * x1 + cross * x2
    == m * rhs0 + (d1 - m * m) * x1 + (cross - m * n) * x2,
)
check(
    "independent rows need no fill",
    [l > 0, Or(m == 0, n == 0)],
    quadratic == reduced(cross),
)
