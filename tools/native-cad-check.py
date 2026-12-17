"""From studio, run ../.venv/bin/python tools/native-cad-check.py after a release build."""

import argparse
import json
import os
import subprocess
from collections import Counter
from itertools import product
from math import cos, pi, radians, sin
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_IN, TopAbs_OUT, TopAbs_SOLID, TopAbs_VERTEX
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS
from OCP.gp import gp_Pnt

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "native-agent/target/release" / ("agentic3d.exe" if os.name == "nt" else "agentic3d")
TOL = 1e-4  # mm, allowing for float32 world coordinates


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def fixture(name):
    return json.loads((ROOT / "examples" / f"{name}.json").read_text())


def flange():
    # Each 24-gon has a straight middle and two truncated pyramids.
    bevel = 0.35
    offset = bevel / cos(pi / 24)

    def volume(radius, cap):
        return 12 * sin(pi / 12) * (
            (5 - 2 * bevel) * radius**2
            + 2 * bevel * (radius**2 + radius * cap + cap**2) / 3
        )

    expected = volume(30, 30 - offset) - volume(9, 9 + offset) - 8 * volume(2.5, 2.5 + offset)
    centers = [(0, 0, 9)]
    for i in range(8):
        angle = i * pi / 4
        centers.append((22 * cos(angle), 22 * sin(angle), 2.5))

    probes = []
    for x, y, radius in centers:
        # Stay clear of triangulation seams. Probe the bore and the surrounding web.
        for distance, inside in [(0, False), (radius - 0.2, False), (radius + 0.6, True)]:
            probes.append((x + distance + 0.013, y + 0.037, inside))
    bounds = [[-30, -30, -2.5], [30, 30, 2.5]]
    return fixture("flange"), None, [expected], bounds, probes, []


def wings():
    scene = fixture("glide-relay")
    del scene["game"], scene["physics"]
    scene["parts"] = {key: scene["parts"][key] for key in ("glider", "wing0", "wing1")}
    scene["parts"]["glider"]["rotation"] = [90, 0, 0]
    corners = []
    for side in (-1, 1):
        angle = radians(side * 23)
        for x, y, z in product((-1, 1), (-2.5, 2.5), (-0.325, 0.325)):
            # Local Z rotation, wing translation, parent X rotation and translation.
            corners.append((
                -48.8 + x * cos(angle) - y * sin(angle),
                -z,
                side * 2 + x * sin(angle) + y * cos(angle),
            ))
    return scene, "cream", [6.5, 6.5], [np.min(corners, 0), np.max(corners, 0)], [], corners


def check_geometry(points, volumes, expected, bounds, corners):
    np.testing.assert_allclose(sorted(volumes), sorted(expected), rtol=2e-5)
    np.testing.assert_allclose([points.min(0), points.max(0)], bounds, atol=TOL, rtol=0)
    for corner in corners:
        require(np.any(np.max(abs(points - corner), axis=1) < TOL), f"Missing wing corner {corner}")


def explore(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    while explorer.More():
        yield explorer.Current()
        explorer.Next()


def read_step(path):
    reader = STEPControl_Reader()
    require(reader.ReadFile(str(path)) == IFSelect_RetDone, f"Cannot read {path}")
    require(reader.TransferRoots() > 0, "No STEP roots transferred")
    shape = reader.OneShape()
    require(BRepCheck_Analyzer(shape).IsValid(), "Invalid STEP topology")
    return shape


def check_step(path, expected, bounds, probes, corners):
    shape = read_step(path)
    solids = list(explore(shape, TopAbs_SOLID))
    require(len(solids) == len(expected), f"STEP contains {len(solids)} solids")
    volumes = []
    for solid in solids:
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, props, True)
        volumes.append(props.Mass())
    points = np.array([BRep_Tool.Pnt_s(TopoDS.Vertex(v)).Coord()
                       for v in explore(shape, TopAbs_VERTEX)])
    check_geometry(points, volumes, expected, bounds, corners)
    if probes:
        classifier = BRepClass3d_SolidClassifier(solids[0])
        for x, y, inside in probes:
            for z in (-2.49, 0, 2.49):
                classifier.Perform(gp_Pnt(x, y, z), 1e-6)
                require(classifier.State() == (TopAbs_IN if inside else TopAbs_OUT),
                        f"Unexpected STEP material at {(x, y, z)}")


def check_stl(path, count, expected, bounds, probes, corners):
    data = path.read_bytes()
    require(len(data) == 84 + 50 * count and int.from_bytes(data[80:84], "little") == count,
            "Binary STL length or triangle count mismatch")
    records = np.frombuffer(data, dtype=[("normal", "<3f4"), ("vertices", "<9f4"), ("attr", "<u2")],
                            offset=84)
    faces = records["vertices"].astype(float).reshape(-1, 3, 3)
    require(np.isfinite(faces).all(), "Non-finite STL coordinates")
    points, indices = np.unique(faces.reshape(-1, 3), axis=0, return_inverse=True)
    edges = Counter()
    neighbors = [set() for _ in points]
    for a, b, c in indices.reshape(-1, 3):
        for i, j in ((a, b), (b, c), (c, a)):
            edges[i, j] += 1
            neighbors[i].add(j)
    for (i, j), n in edges.items():
        require(n == 1 and edges[j, i] == 1, f"Unpaired or repeated STL edge {(i, j)}")

    # Label connected shells so opposite volume errors cannot cancel across parts.
    labels = np.full(len(points), -1)
    shells = 0
    for start in range(len(points)):
        if labels[start] >= 0:
            continue
        stack = [start]
        while stack:
            i = stack.pop()
            if labels[i] < 0:
                labels[i] = shells
                stack.extend(neighbors[i])
        shells += 1
    require(shells == len(expected), f"STL contains {shells} shells")
    holes = 9 if probes else 0
    require(len(points) - len(edges) // 2 + count == 2 * (shells - holes),
            "Unexpected STL Euler characteristic")

    a, b, c = faces.transpose(1, 0, 2)
    u, v = b - a, c - a
    cross = np.cross(u, v)
    require(np.all(np.linalg.norm(cross, axis=1) > 0), "Degenerate STL triangle")
    signed = np.einsum("ij,ij->i", a, cross) / 6
    volumes = np.bincount(labels[indices.reshape(-1, 3)[:, 0]], weights=signed)
    check_geometry(points, volumes, expected, bounds, corners)

    # Vertical lines must miss every bore and cross both caps in the web.
    mask = abs(cross[:, 2]) > 1e-12
    for x, y, inside in probes:
        dx, dy = x - a[mask, 0], y - a[mask, 1]
        s = (dx * v[mask, 1] - dy * v[mask, 0]) / cross[mask, 2]
        t = (dy * u[mask, 0] - dx * u[mask, 1]) / cross[mask, 2]
        hits = (s >= 0) & (t >= 0) & (s + t <= 1)
        z = a[mask, 2] + s * u[mask, 2] + t * v[mask, 2]
        np.testing.assert_allclose(sorted(z[hits]), [-2.5, 2.5] if inside else [],
                                   atol=TOL, err_msg=f"STL line at {(x, y)}")


def client(home):
    def cli(command, **args):
        return json.loads(subprocess.check_output(
            [CLI, command, "-"], input=json.dumps(args), text=True, cwd=ROOT,
            env={**os.environ, "AGENTIC3D_HOME": home, "PATH": ""},
        ))

    return cli


def allegra(home):
    cli = client(home)
    cli("replace", base=1, label="Full ring", scene=fixture("allegra"))
    step = cli("export_cad", format="step")
    stl = cli("export_cad", format="stl")
    shape = read_step(ROOT / step["path"])
    solids = sum(1 for _ in explore(shape, TopAbs_SOLID))
    require(solids == step["solids"] == stl["solids"] == 181, "Missing ring solids")
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, props, True)
    records = np.fromfile(ROOT / stl["path"], offset=84, dtype=[("xyz", "<12f4"), ("attr", "<u2")])
    require(len(records) == stl["triangles"] == step["triangles"] == 184450, "Missing ring faces")
    triangles = records["xyz"][:, 3:].astype(float).reshape(-1, 3, 3)
    volume = np.linalg.det(triangles).sum() / 6
    require(volume > 0, "Empty ring volume")
    np.testing.assert_allclose(props.Mass(), volume, rtol=2e-5)
    print(f"Allegra passed ({solids} solids, summed volume {volume:.4f} mm³)")


def run(home, scene, material, expected, bounds, probes, corners):
    cli = client(home)
    cli("replace", base=1, label="CAD verification", scene=scene)
    options = {} if material is None else {"material": material}
    step_count = None
    for fmt in ("step", "stl"):
        report = cli("export_cad", format=fmt, **options)
        path = ROOT / report["path"]
        count = report["triangles"]
        require(report["units"] == "mm" and report["objects"] == len(expected)
                and type(count) is int and count > 0, f"Invalid CAD report {report}")
        if fmt == "step":
            step_count = count
            check_step(path, expected, bounds, probes, corners)
        else:
            require(count == step_count, "STEP and STL triangle counts differ")
            check_stl(path, count, expected, bounds, probes, corners)
        print(f'{scene["name"]} {fmt.upper()} passed ({len(expected)} solids, {count} triangles)')


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--allegra", action="store_true", help="also import the large jewelry assembly")
    args = parser.parse_args()
    for case in (flange, wings):
        with TemporaryDirectory(prefix="native-cad-") as home:
            run(home, *case())
    if args.allegra:
        with TemporaryDirectory(prefix="native-ring-") as home:
            allegra(home)
