"""Write studio world geometry in millimetres. Input is JSON on stdin."""
from datetime import datetime, timezone
import json
import math
import os
import struct
import sys


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def cross(a, b):
    x, y, z = a
    u, v, w = b
    return y*w-z*v, z*u-x*w, x*v-y*u


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def world_points(mesh, m):
    points = []
    coords = iter(mesh['positions'])
    for x, y, z in zip(coords, coords, coords, strict=True):
        points.append(tuple(m[i]*x + m[i+4]*y + m[i+8]*z + m[i+12] for i in range(3)))
    return points


def triangles(obj, meshes):
    mesh = meshes[obj['mesh']]
    m = obj['matrix']
    mirrored = dot(cross(m[:3], m[4:7]), m[8:11]) < 0
    points = world_points(mesh, m)
    ids = iter(mesh['indices'])
    for i, j, k in zip(ids, ids, ids, strict=True):
        a, b, c = points[i], points[j], points[k]
        if mirrored:
            b, c = c, b
        normal = cross(sub(b, a), sub(c, a))
        length = math.hypot(*normal)
        if length:
            yield a, b, c, tuple(v / length for v in normal)


def stl(path, objects, meshes):
    count = 0
    with open(path, 'wb') as out:
        out.write(b'Agentic3D mm'.ljust(84, b'\0'))
        for obj in objects:
            for a, b, c, n in triangles(obj, meshes):
                out.write(struct.pack('<12fH', *n, *a, *b, *c, 0))
                count += 1
        if not count:
            raise ValueError('No nondegenerate triangles')
        out.seek(80)
        out.write(struct.pack('<I', count))
    return dict(solids=0, surfaces=len(objects), triangles=count)


def placement(obj):
    """Factor an orthogonal transform into local scale and rigid placement."""
    m = obj['matrix']
    axes = [m[i:i+3] for i in (0, 4, 8)]
    x, y, z = (math.hypot(*axis) for axis in axes)
    if not min(x, y, z):
        return None
    unit = [tuple(v / size for v in axis) for axis, size in zip(axes, (x, y, z))]
    if any(abs(dot(unit[i], unit[i-1])) > 1e-12 for i in range(3)):
        return None
    if dot(cross(*unit[:2]), unit[2]) < 0:
        y = -y
    return (x, y, z), unit


def planar_solid(mesh, matrix):
    from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon,
                                    BRepBuilderAPI_MakeSolid, BRepBuilderAPI_Sewing)
    from OCP.BRepCheck import BRepCheck_Analyzer
    from OCP.BRepLib import BRepLib
    from OCP.TopAbs import TopAbs_SHELL
    from OCP.TopoDS import TopoDS
    from OCP.gp import gp_Pnt

    points = [gp_Pnt(*p) for p in world_points(mesh, matrix)]

    def wire(loop):
        polygon = BRepBuilderAPI_MakePolygon()
        for index in loop:
            polygon.Add(points[index])
        polygon.Close()
        return polygon.Wire()

    sewing = BRepBuilderAPI_Sewing()
    if mesh.get('triangulatedSolid'):
        indices = mesh['indices']
        faces = ([indices[i:i+3]] for i in range(0, len(indices), 3))
    else:
        faces = mesh['faces']
    for outer, *holes in faces:
        face = BRepBuilderAPI_MakeFace(wire(outer), True)
        for hole in holes:
            face.Add(wire(hole))
        sewing.Add(face.Face())
    sewing.Perform()
    shell = sewing.SewedShape()
    if shell.IsNull() or shell.ShapeType() != TopAbs_SHELL or sewing.NbFreeEdges():
        raise ValueError('Planar faces did not form a closed shell')
    body = BRepBuilderAPI_MakeSolid(TopoDS.Shell(shell)).Solid()
    if not BRepLib.OrientClosedSolid_s(body) or not BRepCheck_Analyzer(body).IsValid():
        raise ValueError('Invalid planar solid')
    return body


def solid(obj):
    from OCP.BRepPrimAPI import (BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone,
                                 BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere,
                                 BRepPrimAPI_MakeTorus)
    from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

    transform = placement(obj)
    if not transform:
        return None
    (x, y, z), unit = transform
    m = obj['matrix']
    axes = [m[i:i+3] for i in (0, 4, 8)]
    if y < 0:
        axes[1] = [-v for v in axes[1]]
        y = -y
    shape = obj.get('shape')
    center = m[12:15]
    if shape == 'box':
        origin = [v - sum(axis[i] for axis in axes)/2 for i, v in enumerate(center)]
    elif shape in ('cone', 'cylinder'):
        origin = sub(center, [v/2 for v in axes[2]])
    else:
        origin = center
    frame = gp_Ax2(gp_Pnt(*origin), gp_Dir(*unit[2]), gp_Dir(*unit[0]))
    if shape == 'box':
        return BRepPrimAPI_MakeBox(frame, x, y, z).Shape()
    if not math.isclose(x, y, rel_tol=1e-12):
        return None
    if shape == 'cone':
        return BRepPrimAPI_MakeCone(frame, x/2, 0, z).Shape()
    if shape == 'cylinder':
        return BRepPrimAPI_MakeCylinder(frame, x/2, z).Shape()
    if math.isclose(x, z, rel_tol=1e-12):
        if shape == 'sphere':
            return BRepPrimAPI_MakeSphere(frame, x/2).Shape()
        if 'torus' in obj:
            params = obj['torus']
            return BRepPrimAPI_MakeTorus(frame, x*params['radius'], x*params['tube']).Shape()


def facets(out, start, objects, meshes):
    def emit(value):
        nonlocal start
        start += 1
        out.write(f'#{start}={value};\n')
        return f'#{start}'

    app = emit("APPLICATION_CONTEXT('automotive_design')")
    emit(f"APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,{app})")
    pc = emit(f"PRODUCT_CONTEXT('',{app},'mechanical')")
    product = emit(f"PRODUCT('Mesh','Mesh','',({pc}))")
    formation = emit(f"PRODUCT_DEFINITION_FORMATION('','',{product})")
    dc = emit(f"PRODUCT_DEFINITION_CONTEXT('part definition',{app},'design')")
    definition = emit(f"PRODUCT_DEFINITION('design','',{formation},{dc})")
    shape = emit(f"PRODUCT_DEFINITION_SHAPE('','',{definition})")
    mm = emit("(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))")
    rad = emit("(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))")
    sr = emit("(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())")
    context = emit(f"(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT(({mm},{rad},{sr})) REPRESENTATION_CONTEXT('','3D'))")

    def real(value):
        # STEP requires a decimal point even in exponential notation.
        number = repr(float(value)).upper()
        if '.' not in number:
            number = number.replace('E', '.E')
        return number

    def vector(kind, xyz):
        coords = ','.join(map(real, xyz))
        return emit(f"{kind}('',({coords}))")

    def axis(point, z, x):
        normal = vector('DIRECTION', z)
        direction = vector('DIRECTION', x)
        return emit(f"AXIS2_PLACEMENT_3D('',{point},{normal},{direction})")

    origin = axis(vector('CARTESIAN_POINT', (0, 0, 0)), (0, 0, 1), (1, 0, 0))

    def surface(obj):
        points = {}
        faces = []
        for a, b, c, n in triangles(obj, meshes):
            for p in (a, b, c):
                if p not in points:
                    points[p] = vector('CARTESIAN_POINT', p)
            loop = emit(f"POLY_LOOP('',({points[a]},{points[b]},{points[c]}))")
            bound = emit(f"FACE_OUTER_BOUND('',{loop},.T.)")
            frame = axis(points[a], n, sub(b, a))
            plane = emit(f"PLANE('',{frame})")
            faces.append(emit(f"FACE_SURFACE('',({bound}),{plane},.T.)"))
        if not faces:
            raise ValueError('No nondegenerate triangles in ' + obj['mesh'])
        shell = emit("OPEN_SHELL('',(" + ',\n'.join(faces) + "))")
        model = emit(f"SHELL_BASED_SURFACE_MODEL('',({shell}))")
        rep = emit(f"MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',({origin},{model}),{context})")
        return emit(f"REPRESENTATION_MAP({origin},{rep})"), len(faces)

    models = []
    cache = {}
    count = 0
    for obj in objects:
        transform = placement(obj)
        if transform:
            scale, unit = transform
            # Ignore roundoff from extracting identical scales after rotation.
            key = (obj['mesh'], *(format(v, '.14g') for v in scale))
            if key not in cache:
                x, y, z = scale
                matrix = [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]
                cache[key] = surface(dict(mesh=obj['mesh'], matrix=matrix))
            mapping, size = cache[key]
            point = vector('CARTESIAN_POINT', obj['matrix'][12:15])
            target = axis(point, unit[2], unit[0])
        else:
            mapping, size = surface(obj)
            target = origin
        count += size
        models.append(emit(f"MAPPED_ITEM('',{mapping},{target})"))
    rep = emit("SHAPE_REPRESENTATION('',(" + ',\n'.join(models) + f"),{context})")
    emit(f"SHAPE_DEFINITION_REPRESENTATION({shape},{rep})")
    return count


def step(path, objects, meshes):
    import re
    from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
    from OCP.IFSelect import IFSelect_RetDone

    writer = STEPControl_Writer()
    surfaces = []
    for obj in objects:
        mesh = meshes[obj['mesh']]
        if 'faces' in mesh or mesh.get('triangulatedSolid'):
            body = planar_solid(mesh, obj['matrix'])
        else:
            body = solid(obj) if 'shape' in obj or 'torus' in obj else None
        if body is None:
            surfaces.append(obj)
        elif writer.Transfer(body, STEPControl_AsIs) != IFSelect_RetDone:
            raise ValueError('STEP transfer failed')
    solids = len(objects) - len(surfaces)
    if solids and writer.Write(path) != IFSelect_RetDone:
        raise ValueError('STEP write failed')
    count = 0
    if surfaces:
        # Add a separate mesh product to the same AP214 DATA section.
        if solids:
            with open(path) as src:
                prefix = src.read().rsplit('ENDSEC;', 1)[0]
            start = max(map(int, re.findall(r'^#(\d+)', prefix, re.M)))
        else:
            timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
            prefix = f"""ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Studio mesh'),'2;1');
FILE_NAME('model.step','{timestamp}',('Studio'),('Studio'),'Agentic3D','Agentic3D','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN {{ 1 0 10303 214 1 1 1 1 }}'));
ENDSEC;
DATA;
"""
            start = 0
        with open(path, 'w') as out:
            out.write(prefix)
            count = facets(out, start, surfaces, meshes)
            out.write('ENDSEC;\nEND-ISO-10303-21;\n')
    return dict(solids=solids, surfaces=len(surfaces), triangles=count)


if __name__ == '__main__':
    # OpenCascade prints native progress messages on stdout.
    result = os.fdopen(os.dup(1), 'w')
    os.dup2(2, 1)
    path = sys.argv[1]
    export = stl if path.endswith('.stl') else step
    print(json.dumps(export(path, **json.load(sys.stdin))), file=result, flush=True)
