import bpy as b, math
from math import sin,cos,pi,sqrt,radians as D
from mathutils import Vector as V
from pathlib import Path
root=Path(__file__).resolve().parent
b.ops.wm.read_factory_settings(use_empty=True)
sc=b.context.scene
def rgb(h):
    return tuple(((int(h[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1,)
def mat(name,h,r=.42,m=0,coat=.06):
    a=b.data.materials.new(name);a.diffuse_color=rgb(h);a.use_nodes=True
    p=a.node_tree.nodes.get('Principled BSDF')
    for k,v in [('Base Color',rgb(h)),('Roughness',r),('Metallic',m),('Coat Weight',coat),('Coat Roughness',.23)]:p.inputs[k].default_value=v
    return a
red=mat('Persimmon','D95520');light=mat('Apricot','F57D30');dark=mat('Cinnamon','913322')
cream=mat('Vanilla','FFE6B6'); milk=mat('Buttercream','FFF0CE')
paw=mat('Cacao','41232A');sole=mat('Espresso','2A1721');nose=mat('Liquorice','281820',.28)
eye=mat('Obsidian','170E19',.14,0,.32);iris=mat('Chestnut','663122',.24)
glint=mat('Skylight','FFFAEF',.18);p=glint.node_tree.nodes.get('Principled BSDF');p.inputs['Emission Color'].default_value=rgb('FFFAEF');p.inputs['Emission Strength'].default_value=.65
pink=mat('Rose','F28768'); teal=mat('Lagoon','08777B'); sea=mat('Turquoise','119295'); deep=mat('Midnight teal','094553')
edge=mat('Seafoam','57CBC0');gold=mat('Brushed brass','F4AE43',.29,.67); bright=mat('Champagne','FFDA78',.26,.52)
hide=mat('Saddle','974526');tan=mat('Caramel','C77639');thread=mat('Flax','FAD298')
paper=mat('Linen','FFEAC2');fold=mat('Parchment','D99B59');wax=mat('Vermilion','C42327',.29);seal=mat('Scarlet','F64027',.3)
stone=mat('Travertine','FBE4CC',.56);bg=mat('Peach','EDAA89',.68)
def put(o,n,loc,parent=None,rot=(0,0,0),a=None):
    o.name=n;o.parent=parent;o.location=loc;o.rotation_euler=tuple(map(D,rot))
    if a:o.data.materials.append(a)
    return o
def group(n,loc,rot=(0,0,0),parent=None):
    o=b.data.objects.new(n,None);sc.collection.objects.link(o);return put(o,n,loc,parent,rot)
def smooth(o):
    for f in o.data.polygons:f.use_smooth=True
    return o
def ball(n,l,s,a,g=None,r=(0,0,0)):
    b.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40)
    o=put(b.context.object,n,l,g,r,a);o.scale=s;return smooth(o)
def bevel(o,w):
    mod=o.modifiers.new('Soft corners','BEVEL');mod.width=w;mod.segments=5
    o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return smooth(o)
def box(n,l,s,w,a,g=None,r=(0,0,0)):
    b.ops.mesh.primitive_cube_add(size=1)
    o=b.context.object
    for v in o.data.vertices:v.co=V([v.co[i]*s[i] for i in range(3)])
    return bevel(put(o,n,l,g,r,a),w)
def disk(n,l,rad,d,a,g=None,r=(90,0,0),w=.012):
    b.ops.mesh.primitive_cylinder_add(vertices=96,radius=rad,depth=d)
    return bevel(put(b.context.object,n,l,g,r,a),w)
def loop(n,l,rad,t,a,g=None,r=(90,0,0)):
    b.ops.mesh.primitive_torus_add(major_radius=rad,minor_radius=t,major_segments=80,minor_segments=12)
    return smooth(put(b.context.object,n,l,g,r,a))
def mesh(n,v,f,a,g=None,sub=0):
    me=b.data.meshes.new(n);me.from_pydata(v,[],f);me.update()
    o=b.data.objects.new(n,me);sc.collection.objects.link(o);put(o,n,(0,0,0),g,a=a)
    if sub:
        m=o.modifiers.new('Sculpt','SUBSURF');m.levels=m.render_levels=sub
    return smooth(o)
def rings(n,rows,a,g=None,sub=2):
    k=len(rows[0]);v=sum(rows,[]);f=[]
    for i in range(len(rows)-1):
        for j in range(k):
            h=i*k+j;q=i*k+(j+1)%k;f.append((h,q,q+k,h+k))
    f.extend([tuple(reversed(range(k))),tuple(range(len(v)-k,len(v)))])
    return mesh(n,v,f,a,g,sub)
def loft(n,profile,a,g=None):
    return rings(n,[[(x+rx*cos(j*pi/40),y+ry*sin(j*pi/40),z) for j in range(80)] for z,rx,ry,x,y in profile],a,g)
def line(n,pts,w,a,g=None,cy=False):
    c=b.data.curves.new(n,'CURVE');c.dimensions='3D';c.resolution_u=16;c.bevel_depth=w;c.bevel_resolution=4;c.use_fill_caps=True
    s=c.splines.new('BEZIER');s.bezier_points.add(len(pts)-1);s.use_cyclic_u=cy
    for p,co in zip(s.bezier_points,pts):
        p.co=co[:3];p.handle_left_type=p.handle_right_type='AUTO'
        if len(co)>3:p.radius=co[3]
    o=b.data.objects.new(n,c);sc.collection.objects.link(o);return put(o,n,(0,0,0),g,a=a)
def sweep(n,pts,a,g=None,flat=1,sub=2):
    rows=[]
    for i,(*xyz,r) in enumerate(pts):
        t=(V(pts[min(i+1,len(pts)-1)][:3])-V(pts[max(i-1,0)][:3])).normalized()
        u=V((0,1,0)).cross(t).normalized();v=t.cross(u)
        rows.append([V(xyz)+r*(cos(j*pi/24)*u+flat*sin(j*pi/24)*v) for j in range(48)])
    return rings(n,rows,a,g,sub)
# cyclorama
profile=[(-18,-.01),(3,-.01)]+[(3+4*sin(i*pi/64),3.99-4*cos(i*pi/64)) for i in range(1,33)]+[(7,18)]
mesh('Infinity sweep',[(x,y,z) for y,z in profile for x in (-25,25)],[(i,i+1,i+3,i+2) for i in range(0,len(profile)*2-2,2)],bg)
disk('Stone', (0,0,.125),2.19,.25,stone,None,(0,0,0),.075)
disk('Foot',(0,0,.035),2.10,.07,fold,None,(0,0,0),.024)
# plume
tail=sweep('Ringed plume',[(0,.46,.85,.19),(.48,.61,.65,.34),(.92,.65,.61,.41),(1.34,.65,.72,.48),(1.7,.62,.99,.52),(1.96,.59,1.35,.58),(2.1,.55,1.79,.61),(2.1,.51,2.21,.59),(2.04,.49,2.59,.54),(1.92,.46,2.94,.43),(1.78,.44,3.24,.30),(1.77,.43,3.47,.14),(1.85,.42,3.63,.015)],red)
for a in [dark,light,cream]:tail.data.materials.append(a)
for f in tail.data.polygons:
    f.material_index=[1,0,1,2,1,0,1,2,1,0,3,3,1,3][f.index//48] if f.index<576 else (3 if f.index==577 else 1)
body=group('Pip • uniform',(-.22,0,0),(0,0,-12))
for s in [-1,1]:
    x=s*.48;y=.12*s
    ball('Hock',(x,y,.81),(.345,.36,.53),paw,body,(0,-s*13,0))
    foot=group('Boot',(x+s*.065,y-.16,.47),(0,0,16*s),body)
    ball('Paw',(0,0,.032),(.405,.53,.272),paw,foot)
    for j in [-1,0,1]:ball('Toe',(.185*j,-.335+.052*abs(j),.005),(.164,.185,.165),paw,foot)
loft('Uniform',[(.86,.32,.32,0,0),(.94,.72,.55,0,0),(1.14,.86,.66,0,0),(1.54,.82,.65,0,0),(2,.69,.51,0,0),(2.31,.56,.45,0,0),(2.38,.38,.34,0,0)],teal,body)
ball('Collar',(0,0,2.17),(.72,.585,.229),deep,body)
line('Crossbody',[(-.68,0,2.08),(-.55,-.39,2.17),(-.32,-.55,2.01),(.19,-.65,1.68),(.69,-.49,1.39),(1,-.23,1.45)],.112,hide,body)
bag=group('Mailbag',(.95,-.49,1.27),(2,10,9))
box('Gusset',(0,0,0),(1.02,.49,.94),.165,deep,bag)
box('Pocket',(0,-.09,0),(.99,.43,.88),.14,teal,bag)
box('Flap',(0,-.244,.17),(1.04,.24,.55),.112,sea,bag)
line('Welt',[(-.46,-.346,.11),(-.414,-.354,-.038),(0,-.355,-.07),(.414,-.354,-.038),(.46,-.346,.11)],.016,edge,bag)
box('Tab',(0,-.38,-.09),(.19,.075,.34),.036,hide,bag)
disk('Catch',(0,-.432,-.113),.076,.044,gold,bag)
for s in [-1,1]:
    loop('Hardware',(s*.426,0,.46),.084,.024,gold,bag)
line('Leather strap',[(1.39,-.48,1.67),(1.21,-.11,1.94),(.64,.27,2.12),(-.46,.26,2.23)],.073,hide)
# letter and grasp
env=group('Special delivery',(-.35,-.993,1.69),(-9,-9,-4))
box('Envelope',(0,0,0),(1.49,.11,.916),.048,paper,env)
for s in [-1,1]:
    line('Fold',[(s*.706,-.056,-.416),(s*.31,-.057,-.129),(0,-.057,.056)],.009,fold,env)
def panel(n,coords,y,a,g,t=.022):
    v=[(x,y+d,z) for d in (0,t) for x,z in coords];k=len(coords)
    f=[tuple(range(k)),tuple(reversed(range(k,2*k)))]+[(i,i+k,(i+1)%k+k,(i+1)%k) for i in range(k)]
    return bevel(mesh(n,v,f,a,g),t*.39)
panel('Flap shadow',[(-.724,.423),(0,-.167),(.724,.423)],-.082,fold,env,.03)
panel('Flap',[(-.734,.449),(0,-.127),(.734,.449)],-.094,milk,env,.03)
disk('Wax',(0,-.122,-.073),.164,.069,wax,env,w=.027)
loop('Wax edge',(0,-.16,-.073),.126,.018,seal,env)
for s in [-1,1]:ball('Heart',(.032*s,-.166,-.072),(.046,.014,.077),seal,env,(0,32*s,0))
for s in [-1,1]:
    x=-.35+s*.69;z=1.62+s*.111
    sweep('Sleeve',[(-.22+s*.53,-.02,2.012,.24),(-.22+s*.825,-.27,1.89,.292),(x+s*.22,-.62,z,.278),(x+s*.12,-.88,z,.23)],deep)
    ball('Cuff',(x+s*.147,-.822,z),(.247,.19,.244),sea)
    ball('Mitten',(x+s*.09,-1,z),(.24,.244,.25),paw)
    for j in range(3):
        ball('Finger',(x+s*(.008+.035*abs(1-j)),-1.171,z+.124*(1-j)),(.176-.013*j,.13,.098),paw,None,(0,-s*12,0))
    ball('Thumb',(x+s*.056,-1.123,z+.188),(.118,.123,.137),paw)
# head sculpt
head=group('Pip • portrait',(-.33,-.016,3.394),(3,-6,-10))
def section(z):
    h=z/1.244;k=max(.000001,1-abs(h)**2.23)**.475
    return 1.548*k*(1-.103*h),1.171*k
def face(x,z):
    w,d=section(z);return -d*max(.001,1-(x/w)**2)**.5
loft('Russet',[(z,*section(z),0,0) for z in [1.244*sin(i*pi/100) for i in range(-50,51)]],red,head)
def patch(n,outline,center,a,offset):
    rows=[]
    for i in range(13):
        t=1-i/12.05;row=[]
        for x,z in outline:
            x=center[0]+t*(x-center[0]);z=center[1]+t*(z-center[1])
            row.append((x,face(x,z)-offset-.042*(1-t*t) if i else face(x,z)+.014,z))
        rows.append(row)
    # curved marking with open rear
    k=len(outline)
    if sum(outline[i][0]*outline[(i+1)%k][1]-outline[i][1]*outline[(i+1)%k][0] for i in range(k))<0:rows=[r[::-1] for r in rows]
    mesh(n,sum(rows,[]),[(i*k+j,i*k+(j+1)%k,(i+1)*k+(j+1)%k,(i+1)*k+j) for i in range(12) for j in range(k)],a,head,2)
for s in [-1,1]:
    ear=group('Ear',(s*1.115,.014,.776),(0,s*26,s*13),head)
    for scale,y,a in [(1,0,cream),(.778,-.122,dark),(.561,-.184,pink)]:
        loft('Shell',[(z*scale,rx*scale,ry*scale,0,y) for z,rx,ry in [(-.454,.27,.12),(-.256,.522,.236),(.022,.465,.232),(.528,.25,.16),(.694,.116,.103),(.71,.03,.034)]],a,ear)
    for z,reach,a in [(-.19,1.724,red),(-.406,1.687,cream),(-.65,1.467,cream)]:
        sweep('Cheek tuft',[(s*.96,-.28,z+.034,.35),(s*1.28,-.357,z,.288),(s*(reach-.134),-.362,z-.066,.127),(s*reach,-.32,z+.024,.009)],a,head,.83)
    patch('Bib',[(s*x,z) for x,z in [(.048,-.46),(.36,-.35),(.78,-.39),(1.018,-.14),(1.144,.22),(1.266,.347),(1.402,.126),(1.516,-.234),(1.435,-.498),(1.239,-.799),(.93,-.987),(.56,-1.094),(.235,-1.082),(.076,-.9)]],(s*.876,-.605),cream,.031)
    patch('Tear marking',[(s*x,z) for x,z in [(.367,.028),(.525,.337),(.876,.324),(1.017,.06),(.997,-.31),(.782,-.598),(.759,-.634),(.588,-.37),(.385,-.234)]],(s*.697,-.12),dark,.047)
    x=s*.669;z=.026
    socket=group('Eye',(x,face(x,z)-.059,z),(0,s*19,0),head)
    ball('Amber rim',(0,0,0),(.311,.166,.35),iris,socket)
    ball('Glass',(0,-.031,.019),(.29,.179,.322),eye,socket)
    ball('Catchlight',(-.083,-.195,.129),(.069,.032,.069),glint,socket)
    ball('Spark',(.069,-.21,.046),(.028,.017,.028),glint,socket)
    x=s*.714;z=.514+s*.028
    ball('Brow',(x,face(x,z)-.035,z),(.251,.105,.125),milk,head,(-15,s*12,s*22))
    for i in range(3):
        x=s*(.993+.087*i);z=-.404+.034*(i%2)
        ball('Freckle',(x,face(x,z)-.076,z),(.029,.017,.022),tan,head,(0,0,s*30))
ball('Muzzle',(0,-1.035,-.517),(.671,.287,.437),milk,head)
for s in [-1,1]:
    ball('Whisker pad',(s*.209,-1.147,-.369),(.318,.176,.207),milk,head)
loft('Nose',[(-.394,.039,.047,0,-1.346),(-.344,.134,.096,0,-1.354),(-.236,.224,.129,0,-1.343),(-.161,.157,.079,0,-1.32),(-.154,.057,.036,0,-1.32)],nose,head)
def mouth_y(x,z):return -1.035-.287*sqrt(1-(x/.671)**2-((z+.517)/.437)**2)
line('Grin',[(x,mouth_y(x,z)-.015,z,w) for x,z,w in [(-.303,-.537,.25),(-.224,-.604,.85),(-.052,-.656,1),(.11,-.644,1),(.27,-.578,.93),(.371,-.488,.22)]],.032,sole,head)
line('Dimple',[(.306,-1.302,-.491,.1),(.363,-1.29,-.494,.85),(.396,-1.271,-.53,.1)],.023,paw,head)
# peaked service cap
hat=group('Air mail',(-.051,-.025,.88),(1,9,0),head)
loft('Crown',[(-.035,1.035,.884,0,0),(.114,1.089,.944,0,0),(.254,1.227,1.011,-.029,.022),(.419,1.266,1.036,-.044,.044),(.604,1.131,.986,-.084,.069),(.791,.787,.713,-.11,.086),(.853,.362,.325,-.124,.085),(.856,.056,.049,-.125,.085)],teal,hat)
loft('Band',[(-.068,1.05,.923,0,0),(-.058,1.115,.951,0,0),(.134,1.145,.982,0,0),(.177,1.143,.982,0,0)],deep,hat)
for z,rx,ry,a in [(.155,1.153,.99,sea),(-.037,1.104,.947,gold)]:
    line('Braid',[(rx*cos(i*pi/8),ry*sin(i*pi/8),z) for i in range(16)],.022,a,hat,True)
def peak(u,t):
    return (1.062*u,-.371-sqrt(1-u*u)*(.484+.656*t),.033-.124*u*u-.111*t)
v=[peak(j/40,i/10) for i in range(11) for j in range(-40,41)]
o=mesh('Peak',v,[(i,i+81,i+82,i+1) for i in range(810) if i%81!=80],teal,hat,2)
mod=o.modifiers.new('Thickness','SOLIDIFY');mod.thickness=.083
bevel(o,.038)
line('Visor binding',[peak(i/20,.976) for i in range(-20,21)],.022,deep,hat)
ball('Top button',(-.125,.085,.865),(.119,.112,.058),gold,hat)
badge=group('Postal crest',(0,-1.034,.393),(-7,0,0),hat)
disk('Medallion',(0,0,0),.251,.09,gold,badge,w=.024)
disk('Enamel',(0,-.047,0),.209,.025,deep,badge)
loop('Beading',(0,-.063,0),.218,.012,bright,badge)
box('Mail',(0,-.082,0),(.304,.038,.194),.017,bright,badge)
for s in [-1,1]:
    line('Engraving',[(s*.139,-.104,.084),(s*.07,-.104,.025),(0,-.104,-.026)],.012,hide,badge)
    disk('Stud',(s*.925,-.57,.06),.064,.061,gold,hat,(90,0,s*48))
# leather over shoulder
line('Shoulder sling',[(-1.03,-.352,1.794),(-.978,-.543,2.022),(-.853,-.592,2.13),(-.654,-.661,2.018),(-.455,-.771,1.88)],.104,hide)
line('Piping',[(-1.04,-.449,1.805),(-.973,-.643,2.019),(-.849,-.694,2.12),(-.65,-.761,2.011)],.012,tan)
# stage
def aim(o,target):o.rotation_euler=(V(target)-o.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add(location=(0,-17,5.39))
cam=b.context.object;aim(cam,(0,0,2.392));cam.data.type='ORTHO';cam.data.ortho_scale=6.87;sc.camera=cam
world=b.data.worlds.new('Warm bounce');world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=rgb('FFEEE6');world.node_tree.nodes['Background'].inputs[1].default_value=.36;sc.world=world
def soft(n,l,t,size,power,h):
    d=b.data.lights.new(n,'AREA');d.shape='DISK';d.size=size;d.energy=power;d.color=rgb(h)[:3]
    o=b.data.objects.new(n,d);sc.collection.objects.link(o);o.location=l;aim(o,t)
soft('Key',(-4.4,-5.1,8.2),(0,0,2.55),4.6,890,'FFF1DE')
soft('Fill',(4,-4,4.7),(0,0,2.45),4,355,'D8EFFF')
soft('Apricot rim',(2.8,2.3,7.1),(0,0,3),3.1,1050,'FFD296')
soft('Crown light',(-3,1.4,6.2),(0,0,3),2.6,350,'FFE0C5')
sc.render.engine='CYCLES';sc.cycles.device='CPU';sc.cycles.samples=64;sc.cycles.use_denoising=True;sc.cycles.use_adaptive_sampling=False
sc.view_settings.view_transform='AgX';sc.view_settings.look='AgX - Medium High Contrast'
sc.render.resolution_x=sc.render.resolution_y=1024;sc.render.resolution_percentage=100
sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGB';sc.render.filepath=str(root/'result.png')
print('PIP',b.app.version_string,sc.render.engine,sc.cycles.device,sc.cycles.samples,'denoise',sc.cycles.use_denoising,sc.view_settings.view_transform,flush=True)
b.ops.wm.save_as_mainfile(filepath=str(root/'pip.blend'))
b.ops.render.render(write_still=True)
