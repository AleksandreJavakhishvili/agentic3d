import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Vector3, CatmullRomCurve3, TubeGeometry, SphereGeometry, BufferGeometry} from 'three'
const dir=import.meta.dirname
process.env.AGENTIC3D_HOME=join(dir,'.home')
const {evaluate}=await import('../../../src/scene.js')
const {traceImage}=await import('../../../src/tracer.js')
const parts:any={}, assets:any={}, shapes:any={}, materials:any={}
for(const [m,color] of Object.entries({
 fox:'d94a16',sun:'ff812a',stripe:'982b14',milk:'ffebbc',cream:'fff4d9',
 cocoa:'40212a',paw:'301c26',eye:'21151b',nose:'331a20',pink:'ed8462',
 teal:'008383',deep:'034452',mint:'22aaa2',gold:'ffb643',hide:'874021',
 seam:'d99551',wax:'c51c29',paper:'fff0c9',stone:'e8d8c7',peach:'ffa985'
})){
 const gloss:any={gold:.29,eye:.145,nose:.34}
 materials[m]={kind:gloss[m]?'metal':'matte',color:'#'+color,roughness:gloss[m]??.55}
}
type V=number[]
let serial=0
function add(material:string,position:V,dimensions:V,rotation:V=[0,0,0],parent?:string,shape='sphere',asset?:string){
 const id=material+(++serial)
 parts[id]={material,position,dimensions,rotation,parent,shape,asset}
 return id
}
function block(m:string,p:V,d:V,r:number,rot:V=[0,0,0],parent?:string){
 const key='soft'+serial
 shapes[key]={kind:'roundedBox',size:d,radius:r,segments:5}
 return add(m,p,d,rot,parent,'procedural',key)
}
function mesh(m:string,g:BufferGeometry,parent?:string,offset=[0,0,0],rot=[0,0,0]){
 g.computeBoundingBox()
 const b=g.boundingBox!, key='sculpt'+serial
 assets[key]={positions:Array.from(g.attributes.position.array),indices:Array.from(g.index!.array),normals:Array.from(g.attributes.normal.array)}
 return add(m,b.getCenter(new Vector3()).add(new Vector3(...offset)).toArray(),b.getSize(new Vector3()).toArray(),rot,parent,'mesh',key)
}
const curve=(ps:V[])=>new CatmullRomCurve3(ps.map(p=>new Vector3(...p)))
function line(m:string,r:number,ps:V[],parent?:string){
 mesh(m,new TubeGeometry(curve(ps),32,r,12,false),parent)
 for(const p of [ps[0],ps.at(-1)!])add(m,p,[2*r,2*r,2*r],undefined,parent)
}
// Cyclorama and turned porcelain base
add('peach',[0,0,-2],[800,800,4],undefined,undefined,'box')
add('peach',[0,61,40],[400,2,150],[-40,0,0],undefined,'box')
shapes.base={kind:'lathe',profile:[[0,0],[15,0],[15.55,.18],[15.9,.53],[16,1],[16,1.6],[15.9,1.95],[15.55,2.22],[15,2.3],[0,2.3]],segments:160}
add('stone',[1,0,1.15],[32,32,2.3],undefined,undefined,'procedural','base')
add('gold',[1,0,.61],[31.99,31.99,.16],undefined,undefined,'cylinder')

// One continuous brush, split at stripe boundaries
const spine=curve([[0,5,9],[8,6,7],[15,6,9],[19,6,16],[19,6,22],[16,6,27]])
const tail=new TubeGeometry(spine,144,1,48,false)
const pos=tail.attributes.position
for(let i=0;i<=144;i++){
 const t=i/144,c=spine.getPointAt(t)
 const radius=(2.8+2.05*Math.sin(t*2.24))*Math.sqrt(1-Math.pow(t,10)*.9999)
 for(let j=0;j<=48;j++){
  const k=i*49+j,v=new Vector3().fromBufferAttribute(pos,k).sub(c).multiplyScalar(radius).add(c)
  pos.setXYZ(k,v.x,v.y,v.z)
 }
}
tail.computeVertexNormals()
for(let i=0;i<8;i++){
 const g=tail.clone()
 g.setIndex(Array.from(tail.index!.array.slice(i*5184,(i+1)*5184)))
 mesh(['stripe','fox','sun','stripe','sun','stripe','sun','stripe'][i],g)
}
add('stripe',[16,6,27],[.32,.32,.32])
// Boots, haunches and coat
for(const s of [-1,1]){
 add('cocoa',[s*3.6,0,7],[5.9,6.5,9],[0,s*-11,0])
 add('paw',[s*4.25,s*1.45-1,4.15],[6.4,8,4.15],[0,0,s*18])
}
add('fox',[0,0,13],[15.7,13.5,17.6],[0,-6,0])
add('cocoa',[0,-3,13],[12,8,14])
line('hide',.85,[[-6,0,18],[-5,-4,18],[0,-7,15],[5,-5,12],[8,-3,10]])
const bag=block('deep',[8,-3,10],[8,4.4,7],1.25,[0,10,26])
block('teal',[0,-1.97,.95],[8.15,1.25,4.7],.59,undefined,bag)
block('hide',[0,-2.58,-.65],[1.55,.5,3],.23,undefined,bag)
add('gold',[0,-2.89,-.55],[1,.45,1],undefined,bag)
for(const s of [-1,1])add('gold',[3.15*s,-2.61,2.3],[.48,.25,.48],undefined,bag)
const letter=block('paper',[-1,-8,13],[11.9,.84,7.2],.36,[-9,-10,3])
line('seam',.082,[[-5.58,-.43,3.18],[-3,-.43,1.24],[0,-.43,-.54],[3,-.43,1.24],[5.58,-.43,3.18]],letter)
add('wax',[0,-.55,-.42],[2.36,.51,2.36],undefined,letter)
add('gold',[0,-.83,-.42],[1,.14,1],[0,45,0],letter,'box')
for(const s of [-1,1]){
 add('cocoa',[s*6.25,-3.4,14],[5.35,8.6,5.3],[28,0,s*-14])
 const hand=add('paw',[s*4.95-.82,-8.2,12.7-s*.65],[4.5,4.35,4.6],[0,20*s,0])
 add('cocoa',[-s*1.36,-1,1],[1.95,2.28,2.1],undefined,hand)
}
// Tilt the whole mask together
const head=add('fox',[-.85,0,27.25],[27,20,20],[3,-5,1])
function face(m:string,p:V,d:V,tilt=0,yaw=0){
 return add(m,p,d,[0,tilt,yaw],head)
}
for(const s of [-1,1]){
 for(const [m,w,h,y,z] of [['milk',4.4,5.8,0,7.15],['cocoa',3.45,4.64,-1.03,7.25],['pink',2.36,3.3,-1.85,6.96]] as const){
  const g=new SphereGeometry(1,48,32),a=g.attributes.position
  for(let k=0;k<a.count;k++){
   const t=a.getY(k)
   a.setXYZ(k,a.getX(k)*w*(1-.43*t),a.getZ(k)*2.18,t*h)
  }
  g.computeVertexNormals()
  const normals=g.attributes.normal
  for(let k=0;k<normals.count;k++){
   if(!new Vector3().fromBufferAttribute(normals,k).lengthSq()) normals.setXYZ(k,0,0,Math.sign(a.getZ(k)))
  }
  mesh(m,g,head,[10.45*s,y,z],[0,26*s,0])
 }
 face('milk',[s*9,-5.24,-2.45],[10,4.9,6.45],-14*s,26*s)
 face('milk',[s*11,-4.7,-1.15],[9,3.7,3.6],-24*s,19*s)
 face('milk',[s*10,-4.5,-4.05],[8,3.9,3.25],10*s,19*s)
 face('stripe',[s*5.87,-8.09,-.54],[6.3,2.92,7.35],-18*s,21*s)
 face('eye',[s*5.52,-9.27,-.06],[4.43,2.88,5.14],0,18*s)
 face('cream',[s*5.52-.41,-10.61,.93],[.92,.48,.95])
 face('cream',[s*5.52+.51,-10.69,.23],[.36,.24,.38])
 face('milk',[s*5.65,-8.14,3.85+s*.34],[4.25,1.62,2.12],s*14,s*19)
 face('pink',[s*9.14,-7.76,-2.58],[2.54,.66,1.15],0,s*26)
}
face('milk',[0,-9.14,-3.21],[11.4,5.2,6.52])
face('nose',[0,-11.71,-1.77],[3.31,1.83,2.18])
line('paw',.17,[[0,-12,-2.34],[0,-11.8,-3.24]],head)
line('paw',.19,[[-2.48,-11.49,-3.43],[-1.7,-11.65,-3.91],[0,-11.8,-3.25],[1.46,-11.68,-3.78],[2.47,-11.51,-3.35],[2.86,-11.4,-2.87]],head)
// Peaked cap and winged brass cockade
const cap=add('deep',[-.7,-1.7,8.19],[17,15,5],[8,-6,0],head)
function hat(m:string,p:V,d:V,t=0){add(m,p,d,[0,t,0],cap)}
hat('teal',[-.45,.34,2],[20,17.35,6.45])
hat('deep',[0,-6.8,-.53],[17.8,9.66,1.38])
hat('teal',[0,-6.8,-.29],[17.8,9.66,1.27])
hat('gold',[0,-7.72,1.47],[3.96,1.19,3.96])
hat('deep',[0,-8.27,1.47],[3,.39,3])
block('gold',[0,-8.51,1.47],[1.79,.24,1.21],.1,undefined,cap)
for(const s of [-1,1])for(let j=0;j<2;j++)
 hat('gold',[s*2.64,-7.38,1.41+j*.73],[2.44+j*.74,.59,.52],-12*s)
hat('gold',[0,0,5.19],[1.84,1.84,.86])

const target=[3,0,20]
const panel=(position:V,size:number,power:number,color:string)=>({position,size,power,color,target})
const frame=evaluate({version:1,name:'Pip • Special Delivery',generator:'assembly',parameters:{},
 parts,materials,assets,shapes,camera:{eye:[24,-105,37],target,span:54},
 environment:{strength:.48},exposure:0,lights:{
 key:panel([-35,-42,69],42,45000,'#fff2de'),
 fill:panel([45,-42,37],36,17400,'#deeeff'),
 rim:panel([20,19,61],23,29000,'#ffcf92')
 }})
writeFileSync(join(dir,'scene.json'),JSON.stringify(frame.scene))
if (!process.argv.includes("--scene-only")) {
const {png}=await traceImage(frame,{width:1024,height:1024,samples:64})
writeFileSync(join(dir,'result.png'),png)
}
