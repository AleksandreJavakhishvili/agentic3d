import bpy as b, math as m, os
from mathutils import Vector, Quaternion
from math import sin,cos,pi
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
p=b.context.preferences.addons['cycles'].preferences
p.compute_device_type='METAL'
p.get_devices()
for d in p.devices:d.use=d.type=='METAL'
s.cycles.device='GPU'
s.cycles.samples=64
s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=1024
s.render.resolution_percentage=100
s.render.image_settings.file_format='PNG'
s.render.filepath=os.path.abspath('result.png')
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
def mat(h,r=.43,metal=0):
 a=b.data.materials.new(h);a.use_nodes=True
 n=a.node_tree.nodes.get('Principled BSDF')
 n.inputs['Base Color'].default_value=[(i/255)**2.2 for i in bytes.fromhex(h)]+[1]
 n.inputs['Roughness'].default_value=r
 n.inputs['Metallic'].default_value=metal
 return a
rust=mat('DA5021');orange=mat('F57329');cream=mat('FFEBBE');white=mat('FFFAE5')
dark=mat('42232A');paw=mat('301E28');mask=mat('922F1C')
black=mat('170F19',.14);nose=mat('291720',.29)
pink=mat('FF9378');teal=mat('08717A');sea=mat('149498');deep=mat('103E4B')
gold=mat('FFB944',.27,.7);tan=mat('B86232');brown=mat('743823')
wax=mat('D92B28',.29);stone=mat('FFE7CE');bg=mat('EFA991')
def place(o,c,a,parent=None,rot=(0,0,0)):
 o.parent=parent;o.location=c;o.rotation_euler=rot
 if a:o.data.materials.append(a)
 return o
def group(c,rot,parent=None):
 o=b.data.objects.new('pivot',None);s.collection.objects.link(o)
 return place(o,c,None,parent,rot)
def smooth(o):
 for f in o.data.polygons:f.use_smooth=True
 return o
def ball(c,r,a,g=None,t=(0,0,0)):
 b.ops.mesh.primitive_uv_sphere_add(segments=56,ring_count=36)
 o=b.context.object;o.scale=r
 return place(smooth(o),c,a,g,t)
def block(c,r,be,a,g=None,t=(0,0,0),disc=False):
 if disc:b.ops.mesh.primitive_cylinder_add(vertices=128)
 else:b.ops.mesh.primitive_cube_add()
 o=b.context.object
 for v in o.data.vertices:
  for j in range(3):v.co[j]*=r[j]
 q=o.modifiers.new('rounded','BEVEL');q.width=be;q.segments=6
 o.modifiers.new('normals','WEIGHTED_NORMAL')
 return place(smooth(o),c,a,g,t)
def line(pts,w,a,g=None):
 d=b.data.curves.new('line','CURVE');d.dimensions='3D';d.bevel_depth=w;d.bevel_resolution=4;d.resolution_u=16;d.use_fill_caps=True
 sp=d.splines.new('BEZIER');sp.bezier_points.add(len(pts)-1)
 for v,x in zip(sp.bezier_points,pts):
  v.co=x;v.handle_left_type=v.handle_right_type='AUTO'
 o=b.data.objects.new('line',d);s.collection.objects.link(o)
 return place(o,(0,0,0),a,g)
# loft through oval sections, local y as depth
def loft(rows,a,g=None,depth=1,bands=None):
 V=[];F=[];N=40
 for i,(*c,r) in enumerate(rows):
  u=Vector(rows[min(i+1,len(rows)-1)][:3])-Vector(rows[max(0,i-1)][:3])
  x=Vector((u.z,0,-u.x)).normalized();y=u.normalized().cross(x)
  for j in range(N):
   h=2*pi*j/N;V.append(Vector(c)+r*(cos(h)*x+depth*sin(h)*y))
   if i:
    k=i*N+j;l=i*N+(j+1)%N
    F.append((k-N,l-N,l,k))
 F.extend([tuple(reversed(range(N))),tuple(range(len(V)-N,len(V)))])
 d=b.data.meshes.new('loft');d.from_pydata(V,[],F)
 o=b.data.objects.new('loft',d);s.collection.objects.link(o);place(smooth(o),(0,0,0),a,g)
 if bands:
  d.materials.append(orange)
  for i,f in enumerate(d.polygons):f.material_index=sum(i//N>=z for z in bands)%2
 q=o.modifiers.new('soft','SUBSURF');q.levels=q.render_levels=2
 return o
block((0,0,.114),(2.64,2.64,.115),.068,stone,disc=True)
block((0,0,.07),(2.645,2.645,.014),.009,gold,disc=True)
loft([(.1,.52,1,.18),(.68,.65,.86,.34),(1.16,.73,.77,.46),(1.57,.77,.83,.52),(1.96,.81,1.04,.57),(2.24,.85,1.39,.61),(2.4,.88,1.8,.64),(2.44,.91,2.24,.64),(2.4,.95,2.65,.6),(2.28,.99,3,.53),(2.1,1,3.31,.42),(2,1,3.57,.29),(1.98,1,3.79,.12),(2.02,1,3.88,.015)],mask,depth=.94,bands=[2,4,6,8,10])
for i in [-1,1]:
 ball((i*.49,i*.12,.84),(.374,.39,.59),dark,t=(0,-i*.23,0))
 ball((i*.6,i*.16-.17,.468),(.41,.56,.266),paw,t=(0,0,i*.27))
 for j in [-1,0,1]:
  ball((i*.69+j*.139,i*.16-.56+i*j*.037,.435),(.128,.14,.114),dark)
ball((0,0,1.68),(.945,.73,1.06),dark)
ball((-.04,-.045,2.09),(.89,.72,.83),rust)
ball((-.06,-.59,2.15),(.59,.22,.66),cream)
for z,a in [(0,brown),(.03,tan)]:
 line([(-.83,-.14,2.59+z),(-.66,-.58,2.45+z),(-.16,-.823,2.13+z),(.47,-.79,1.8+z),(.97,-.53,1.53+z)],.106,a)
bag=group((1.025,-.635,1.42),(.03,.14,.35))
block((0,0,0),(.565,.272,.489),.154,deep,bag)
block((0,-.051,.025),(.544,.27,.455),.139,teal,bag)
block((0,-.288,.204),(.557,.099,.272),.096,sea,bag)
line([(-.48,-.383,.13),(-.42,-.39,.025),(0,-.391,.007),(.42,-.39,.025),(.48,-.383,.13)],.013,deep,bag)
block((0,-.391,-.06),(.101,.035,.17),.032,tan,bag)
ball((0,-.438,-.05),(.077,.034,.077),gold,bag)
loft([(.57,0,2.43,.14),(.93,-.04,2.34,.32),(1.21,-.17,2.1,.297),(1.31,-.42,1.94,.17)],dark)
ball((1.266,-.565,1.98),(.273,.28,.235),paw)
loft([(-.52,0,2.39,.1),(-.94,-.19,2.25,.331),(-1.08,-.52,1.94,.33),(-.92,-.86,1.79,.24)],dark)
letter=group((-.334,-.97,1.956),(-.135,-.17,.06))
block((0,0,0),(.655,.055,.421),.044,white,letter)
for i in [-1,1]:
 line([(i*.633,-.056,.37),(i*.32,-.059,.112),(0,-.06,-.082)],.017,tan,letter)
 line([(i*.621,-.056,-.38),(i*.219,-.056,.017)],.009,cream,letter)
ball((0,-.081,-.052),(.145,.055,.145),wax,letter)
ball((0,-.135,-.052),(.07,.014,.07),gold,letter)
ball((-.89,-1.043,1.798),(.29,.228,.255),paw)
ball((-.722,-1.17,1.9),(.124,.099,.15),dark)
H=group((-.324,-.035,3.78),(.037,-.102,.105))
ball((0,0,0),(1.624,1.187,1.357),rust,H)
for i in [-1,1]:
 E=group((i*1.12,0,.88),(0,i*.53,0),H)
 for a,y,k in [(rust,0,1),(cream,-.128,.89),(dark,-.214,.694),(pink,-.266,.47)]:
  loft([(0,y,-.38*k,.11*k),(0,y,-.21*k,.496*k),(0,y,.14*k,.572*k),(0,y,.65*k,.324*k),(0,y,.9*k,.15*k),(0,y,.914*k,.035*k)],a,E,.54)
 ball((i*.715,-.924,-.078),(.535,.223,.612),mask,H,(0,-i*.26,i*.41))
 ball((i*.878,-.799,-.487),(.732,.305,.412),cream,H,(0,-i*.22,i*.45))
 for x,z,u in [(1.85,-.153,.18),(1.721,-.624,-.083),(1.435,-.984,-.255)]:
  loft([(i*.58,-.87,-.58,.12),(i*.96,-.839,-.5,.383),(i*(x-.27),-.65,z-u,.292),(i*x,-.48,z,.018)],cream,H,.82)
 ball((i*.704,-1.127,.013),(.294,.151,.342),nose,H,(0,0,i*.33))
 ball((i*.693,-1.163,.017),(.266,.165,.309),black,H,(0,0,i*.33))
 ball((i*.663-.066,-1.316,.147),(.071,.031,.074),white,H)
 ball((i*.659+.074,-1.323,.052),(.027,.013,.027),white,H)
 ball((i*.684,-.993,.57),(.248,.103,.143),cream,H,(.38,i*.18,i*.35))
 for j in range(3):
  ball((i*(.953+j*.087),-1.124+j*.038,-.383+.044*(j%2)),(.036,.024,.034),orange,H)
ball((0,-1.018,-.475),(.687,.335,.43),cream,H)
ball((0,-1.331,-.337),(.21,.123,.132),nose,H)
line([(0,-1.364,-.416),(0,-1.37,-.539)],.024,paw,H)
for i in [-1,1]:
 line([(0,-1.366,-.527),(i*.13,-1.352,-.587),(i*.259,-1.332,-.557),(i*.352,-1.309,-.473-i*.028)],.026,paw,H)
# peaked cap
C=group((-.082,-.111,1.079),(.133,.112,-.083),H)
block((0,0,.018),(1.06,.929,.162),.075,deep,C,disc=True)
ball((0,-.767,-.077),(1.063,.695,.098),deep,C)
ball((0,-.76,-.04),(1.058,.687,.091),teal,C)
loft([(0,0,.076,.972),(0,0,.146,1.175),(0,0,.339,1.227),(0,0,.541,.98),(0,0,.635,.524),(0,0,.66,.04)],teal,C,.858)
ball((0,0,.658),(.113,.112,.056),gold,C)
line([(-.908,-.502,.065),(-.633,-.774,.044),(0,-.939,.018),(.633,-.774,.044),(.908,-.502,.065)],.032,gold,C)
ball((0,-1.002,.286),(.272,.075,.251),gold,C)
ball((0,-1.052,.286),(.216,.046,.194),deep,C)
block((0,-1.101,.286),(.145,.017,.093),.016,gold,C)
line([(-.135,-1.122,.359),(0,-1.122,.277),(.135,-1.122,.359)],.012,brown,C)
b.ops.mesh.primitive_plane_add(size=200);place(b.context.object,(0,0,0),bg)
s.world=b.data.worlds.new('studio');s.world.use_nodes=True
s.world.node_tree.nodes['Background'].inputs[0].default_value=(.69,.49,.439,1)
def aim(o,c):
 o.rotation_euler=(Vector(c)-o.location).to_track_quat('-Z','Y').to_euler()
def light(c,power,size,color):
 b.ops.object.light_add(type='AREA',location=c);o=b.context.object
 o.data.energy=power;o.data.shape='DISK';o.data.size=size;o.data.color=color;aim(o,(0,0,2.65))
light((-4,-5,8),930,5,(1,.851,.716))
light((4,-4,5),463,4,(.738,.897,1))
light((2,3,7),1150,3,(1,.62,.34))
b.ops.object.camera_add(location=(4.6,-19,7.53))
s.camera=b.context.object;aim(s.camera,(.179,0,2.81))
s.camera.data.type='ORTHO';s.camera.data.ortho_scale=7.26
b.ops.render.render(write_still=True)
