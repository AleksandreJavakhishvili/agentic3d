import bpy, math, os
from math import sin, cos, pi
from mathutils import Vector

b = bpy
b.ops.wm.read_factory_settings(use_empty=True)
s = b.context.scene
s.render.engine = 'CYCLES'
prefs = b.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = 'METAL'
prefs.get_devices()
for device in prefs.devices:
    device.use = device.type == 'METAL'
s.cycles.device = 'GPU'
s.cycles.samples = 64
s.cycles.use_denoising = True
s.render.resolution_x = s.render.resolution_y = 1024
s.render.resolution_percentage = 100
s.render.image_settings.file_format = 'PNG'
s.render.filepath = os.path.abspath('result.png')
s.view_settings.view_transform = 'AgX'
s.view_settings.look = 'AgX - Medium High Contrast'

def mat(name, hexcode, rough=.47, metal=0):
    m = b.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = tuple((v/255)**2.2 for v in bytes.fromhex(hexcode))+(1,)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    return m

red = mat('Persimmon','D84B1D')
light = mat('Tangerine','F5782C')
ring = mat('Cinnamon','9D301B')
cream = mat('Butter','FFEDC9')
brown = mat('Espresso','41232A')
paw = mat('Cocoa','301D25')
eye = mat('Glass','180F19',.14)
white = mat('Glint','FFFFFF',.18)
teal = mat('Lagoon','087880',.38)
deep = mat('Petrol','084351')
trim = mat('Turquoise','1EA1A0')
gold = mat('Brass','FFBD4D',.28,.65)
leather = mat('Saddle','924426')
paper = mat('Vellum','FFF3D4')
wax = mat('Vermilion','C62028',.32)
stone = mat('Porcelain','F5DCC1')
peach = mat('Apricot','F3AB89')

def place(o,pos,parent,rot):
    o.parent = parent
    o.location = pos
    o.rotation_euler = rot
    return o

def group(pos,rot=(0,0,0),parent=None):
    o = b.data.objects.new('Pivot',None)
    s.collection.objects.link(o)
    return place(o,pos,parent,rot)

def finish(o,m,pos,parent,rot):
    o.data.materials.append(m)
    for f in o.data.polygons:
        f.use_smooth = True
    return place(o,pos,parent,rot)

def ball(m,pos,size,parent=None,rot=(0,0,0)):
    b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=32)
    o = b.context.object
    o.scale = size if isinstance(size,tuple) else (size,)*3
    return finish(o,m,pos,parent,rot)

def block(m,pos,dims,r,parent=None,rot=(0,0,0),round=False):
    if round:
        b.ops.mesh.primitive_cylinder_add(vertices=128)
    else:
        b.ops.mesh.primitive_cube_add()
    o = b.context.object
    for v in o.data.vertices:
        v.co = tuple(x*d/2 for x,d in zip(v.co,dims))
    mod = o.modifiers.new('Rolled edges','BEVEL')
    mod.width = r
    mod.segments = 6
    o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return finish(o,m,pos,parent,rot)

def line(m,pts,r,parent=None):
    c = b.data.curves.new('Piping','CURVE')
    c.dimensions = '3D'
    c.bevel_depth = r
    c.bevel_resolution = 4
    c.use_fill_caps = True
    sp = c.splines.new('BEZIER')
    sp.bezier_points.add(len(pts)-1)
    for p,xyz in zip(sp.bezier_points,pts):
        p.co = xyz
        p.handle_left_type = p.handle_right_type = 'AUTO'
    o = b.data.objects.new('Piping',c)
    s.collection.objects.link(o)
    c.materials.append(m)
    return place(o,(0,0,0),parent,(0,0,0))

# Swept elliptical sections in the portrait plane
def sweep(colors,rows,parent=None,depth=1):
    verts,faces = [],[]
    n = 40
    for j,(x,y,z,r,*band) in enumerate(rows):
        a = rows[max(0,j-1)]
        q = rows[min(len(rows)-1,j+1)]
        t = math.atan2(q[0]-a[0],q[2]-a[2])
        for k in range(n):
            u = k*2*pi/n
            verts.append((x+r*cos(t)*cos(u), y+r*depth*sin(u), z-r*sin(t)*cos(u)))
            if j:
                i = j*n+k
                h = j*n+(k+1)%n
                faces.append((i-n,h-n,h,i))
    mesh = b.data.meshes.new('Sculpt')
    mesh.from_pydata(verts,[],faces)
    o = b.data.objects.new('Sculpt',mesh)
    s.collection.objects.link(o)
    finish(o,colors[0],(0,0,0),parent,(0,0,0))
    for m in colors[1:]:
        mesh.materials.append(m)
    for f in mesh.polygons:
        row = rows[f.index//n]
        if len(row)>4:
            f.material_index = row[4]
    sub = o.modifiers.new('Polish','SUBSURF')
    sub.render_levels = 2

block(stone,(.34,0,.12),(4.86,4.86,.24),.085,round=True)
sweep([red,light,ring,cream],[
 (0,.48,.74,0),(.62,.65,.68,.34),(1.15,.72,.66,.44,1),
 (1.64,.73,.8,.51,2),(2.03,.75,1.1,.55,1),
 (2.29,.76,1.51,.56,2),(2.43,.77,1.99,.57,1),
 (2.44,.77,2.46,.565,2),(2.36,.76,2.92,.54,1),
 (2.24,.74,3.29,.49,3),(2.22,.72,3.58,.39,3),
 (2.29,.71,3.86,.23,3),(2.43,.7,4.06,0)])
for d in [-1,1]:
    ball(brown,(d*.43,0,.94),(.34,.37,.56),rot=(0,d*.19,0))
    ball(paw,(d*.51,-.17-d*.13,.49),(.38,.53,.265),rot=(0,0,d*.26))
ball(brown,(0,0,1.55),(.835,.69,.955))
ball(red,(0,0,2.13),(.83,.68,.79))
ball(cream,(0,-.53,2.2),(.54,.19,.59))

# Satchel, sling and rolled flap
line(leather,[(.58,.23,2.55),(.63,-.35,2.52),(.38,-.665,2.29),
              (-.21,-.74,1.91),(-.74,-.58,1.63)],.108)
bag = group((-.83,-.555,1.39),(.04,.16,-.39))
block(deep,(0,0,0),(1.06,.48,.88),.155,bag)
block(teal,(0,-.07,0),(1.01,.42,.82),.13,bag)
block(trim,(0,-.248,.187),(1.045,.166,.51),.08,bag)
block(teal,(0,-.264,.207),(1.04,.164,.485),.08,bag)
block(leather,(0,-.35,-.048),(.164,.064,.32),.03,bag)
ball(gold,(0,-.395,-.055),(.072,.034,.072),bag)
ball(brown,(-.8,-.06,2.03),(.31,.37,.54),rot=(0,.38,0))
ball(paw,(-1.015,-.39,1.85),(.256,.32,.245))
ball(brown,(.82,-.16,1.955),(.324,.36,.57),rot=(0,-.32,0))
ball(brown,(.89,-.501,1.705),(.283,.425,.29))
env = group((.215,-.886,1.956),(-.15,-.206,.08))
block(paper,(0,0,0),(1.14,.105,.761),.049,env)
line(stone,[(-.535,-.053,.321),(0,-.056,-.061),(.535,-.053,.321)],.017,env)
ball(wax,(0,-.074,-.052),(.126,.041,.121),env)
ball(gold,(0,-.116,-.05),(.044,.012,.044),env)
ball(paw,(.72,-.939,1.771),(.27,.226,.249))
ball(paw,(.568,-1.034,1.866),(.129,.132,.125))

head = group((-.065,-.065,3.716),(-.046,-.081,.102))
ball(red,(0,0,0),(1.56,1.166,1.292),head)
for d in [-1,1]:
    ear = group((1.14*d,-.015,.85),(0,d*.52,0),head)
    for m,y,w,h in [(ring,0,.49,.79),(cream,-.12,.449,.756),(brown,-.233,.318,.615)]:
        sweep([m],[(0,y,-.42,0),(0,y,-.25,w),(0,y,.13,w),
                   (0,y,h*.79,w*.55),(0,y,h,w*.265),(0,y,h,0)],ear,.54)
    # swept whisker locks
    for i in range(2):
        sweep([cream],[(d*.46,-.818,-.422,0),(d*.92,-.78,-.41,.372),
                       (d*1.26,-.636,-.34-i*.13,.305-i*.03),
                       (d*1.57,-.48,-.18-i*.38,.152),
                       (d*(1.785-.15*i),-.355,.015-i*.541,0)],head,.66)
    ball(cream,(d*.953,-.834,-.346),(.574,.252,.365),head,(0,-d*.2,d*.52))
    ball(ring,(d*.652,-1.014,-.106),(.39,.131,.505),head,(0,-d*.24,d*.31))
    ball(eye,(d*.65,-1.109,.021),(.249,.158,.302),head,(0,0,d*.36))
    ball(white,(d*.65-.064,-1.26,.121),.052,head)
    ball(white,(d*.65+.058,-1.264,.052),.019,head)
    ball(cream,(d*.655,-.973,.548),(.232,.102,.124),head,(0,d*.17,d*.33))

ball(cream,(0,-1.069,-.354),(.632,.274,.411),head)
ball(paw,(0,-1.352,-.201),(.184,.112,.119),head)
line(paw,[(-.234,-1.316,-.427),(-.105,-1.334,-.493),
          (.066,-1.328,-.512),(.225,-1.314,-.45),(.329,-1.298,-.346)],.026,head)
ball(paw,(.326,-1.298,-.35),.034,head)

cap = group((-.072,-.148,1.053),(.105,.188,-.056),head)
ball(deep,(0,0,.031),(1.029,.938,.321),cap)
ball(deep,(0,-.803,-.031),(.959,.696,.099),cap)
ball(teal,(0,-.803,-.005),(.949,.685,.094),cap)
block(deep,(0,0,.138),(2.021,1.883,.32),.087,cap,round=True)
ball(teal,(0,.011,.372),(1.176,1.056,.428),cap)
line(gold,[(-.894,-.447,.153),(-.633,-.746,.126),(0,-.96,.112),
           (.633,-.746,.126),(.894,-.447,.153)],.027,cap)
ball(gold,(0,-1.027,.378),(.231,.062,.229),cap)
block(deep,(0,-1.09,.379),(.279,.034,.177),.016,cap)
line(gold,[(-.122,-1.112,.451),(0,-1.113,.366),(.122,-1.112,.451)],.014,cap)

# Infinity cove
profile = [(-30,0),(3,0)]+[(3+4*sin(i*pi/48),4-4*cos(i*pi/48)) for i in range(1,25)]+[(7,30)]
mesh = b.data.meshes.new('Sweep')
mesh.from_pydata([(x,y,z) for y,z in profile for x in (-35,35)],[],
                 [(i,i+1,i+3,i+2) for i in range(0,len(profile)*2-2,2)])
o = b.data.objects.new('Studio',mesh)
s.collection.objects.link(o)
finish(o,peach,(0,0,0),None,(0,0,0))
s.world = b.data.worlds.new('Ambient')
s.world.color = (.34,.26,.246)
def aim(o,target):
    o.rotation_euler = (Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
def soft(pos,power,size,color):
    b.ops.object.light_add(type='AREA',location=pos)
    o = b.context.object
    o.data.shape = 'DISK'
    o.data.energy = power
    o.data.size = size
    o.data.color = color
    aim(o,(0,0,2.5))
soft((-4.6,-5.1,8.6),990,5,(1,.854,.705))
soft((4,-5,5.2),550,4,(.8,.901,1))
soft((2.3,3.2,7.5),1100,3.4,(1,.676,.414))
b.ops.object.camera_add(location=(4.25,-20,6.85))
s.camera = b.context.object
aim(s.camera,(.395,0,2.685))
s.camera.data.type = 'ORTHO'
s.camera.data.ortho_scale = 7.13
b.ops.render.render(write_still=True)
