import { openStudio } from '../../../../src/sdk.js'
import {Vector3 as V, Euler, BufferGeometry, Float32BufferAttribute, CatmullRomCurve3, TubeGeometry} from 'three'
import {writeFileSync,copyFileSync} from 'node:fs'

const parts:any={}, assets:any={}, materials:any={}
function paint(name:string,color:string,roughness=.47,kind='matte'){
  materials[name]={kind,color:'#'+color,roughness}
}
for(const [k,c] of Object.entries({
 rust:'CF4820',flame:'EE6726',copper:'A52C18',cocoa:'47232A',coffee:'311D24',mask:'8B3020',
 milk:'FFF0CD',honey:'FFBF74',blush:'EB7447',inner:'713036',rose:'EF9275',
 teal:'007577',lagoon:'039698',deep:'073F4B',edge:'38BBB2',leather:'804028',tan:'BC6A36',
 paper:'FFF1CF',fold:'DDA972',wax:'C32432',coral:'FE5240',stone:'F7DEBF',sand:'DDB89C',peach:'F3A786'
})) paint(k,c)
paint('gold','FFBC47',.26,'metal');paint('brass','B26A24',.33,'metal')
paint('eye','190F19',.1);paint('iris','57251B',.21);paint('nose','28171C',.26);paint('shine','FFFFFF',.16)
const pi=Math.PI, {sin,cos,abs,pow}=Math
type P=[number,number,number]
type Map3=(p:P)=>P
const identity:Map3=p=>p
function frame(c:P,angles:P=[0,0,0],parent:Map3=identity):Map3{
 const e=new Euler(...angles,'ZXY'), offset=new V(...c)
 return p=>parent(new V(...p).applyEuler(e).add(offset).toArray())
}
let serial=0
function mesh(label:string,material:string,g:BufferGeometry,map:Map3=identity){
 const id=label+'_'+(++serial), positions:number[]=[],indices:number[]=[]
 const a=g.getAttribute('position'), low=[Infinity,Infinity,Infinity],high=low.map(x=>-x)
 for(let i=0;i<a.count;i++){
   const p=map([a.getX(i),a.getY(i),a.getZ(i)])
   p.forEach((v,j)=>{v=Math.round(v*1e5)/1e5;positions.push(v);low[j]=Math.min(low[j],v);high[j]=Math.max(high[j],v)})
 }
 const idx=g.index!.array
 for(let i=0;i<idx.length;i+=3)indices.push(idx[i],idx[i+1],idx[i+2])
 const b=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(positions,3)).setIndex(indices)
 b.computeVertexNormals()
 const normals=Array.from(b.getAttribute('normal').array,x=>Math.round(x*1e6)/1e6)
 assets[id]={positions,indices,normals}
 parts[id]={shape:'mesh',asset:id,material,position:low.map((v,j)=>(high[j]+v)/2),dimensions:low.map((v,j)=>Math.max(.001,high[j]-v))}
}
const sp=(x:number,e:number)=>Math.sign(x)*pow(abs(x),e)
// Latitude rings share pole vertices and wrap without a seam.
function surface(n:number,m:number,fn:(u:number,t:number)=>P){
 const p:number[]=[],idx:number[]=[]
 const at=(i:number,j:number)=>j===0?0:j===m?1+(m-1)*n:1+(j-1)*n+i%n
 for(let j=0;j<=m;j++)for(let i=0;i<((j===0||j===m)?1:n);i++)p.push(...fn(2*pi*i/n,j/m))
 for(let j=0;j<m;j++)for(let i=0;i<n;i++){
  const a=at(i,j),b=at(i+1,j),c=at(i+1,j+1),d=at(i,j+1)
  if(j)idx.push(a,b,c)
  if(j<m-1)idx.push(a,c,d)
 }
 return new BufferGeometry().setAttribute('position',new Float32BufferAttribute(p,3)).setIndex(idx)
}
function oval(label:string,mat:string,c:P,r:P,f=identity,e=1,warp:Map3=identity,n=40){
 const g=surface(n,n/2,(u,t)=>{
   const v=(t-.5)*pi,s=sp(cos(v),e)
   return warp([r[0]*s*sp(cos(u),e),r[1]*s*sp(sin(u),e),r[2]*sp(sin(v),e)])
 })
 mesh(label,mat,g,frame(c,[0,0,0],f))
}
function line(label:string,mat:string,pts:P[],r:number,f=identity,loop=false){
 const path=new CatmullRomCurve3(pts.map(p=>new V(...p)),loop)
 mesh(label,mat,new TubeGeometry(path,Math.max(16,pts.length*5),r,10,loop),f)
}
function ring(label:string,mat:string,c:P,rx:number,ry:number,r:number,f=identity){
 line(label,mat,Array.from({length:24},(_,i)=>[c[0]+rx*cos(i*pi/12),c[1]+ry*sin(i*pi/12),c[2]] as P),r,f,true)
}
const O:P=[0,0,0]
// A rolled stone edge above a recessed foot
function drum(label:string,mat:string,c:P,r:P,f=identity,e=.32){
 mesh(label,mat,surface(96,32,(u,t)=>{
  const v=pi*(t-.5),s=sp(cos(v),e)
  return [r[0]*s*cos(u),r[1]*s*sin(u),r[2]*sp(sin(v),e)]
 }),frame(c,O,f))
}
drum('footingRound','sand',[0,0,.65],[34.5,34.5,.65])
drum('porcelain','stone',[0,0,2.2],[36,36,1.55])
ring('inlay','gold',[0,0,1.18],35.1,35.1,.19)
const bg:number[]=[],faces:number[]=[]
const profile=[[-420,-.03],[75,-.03]]
for(let i=1;i<=32;i++)profile.push([75+65*sin(i*pi/64),65-65*cos(i*pi/64)-.03])
profile.push([140,350])
profile.forEach(([y,z],i)=>{bg.push(-450,y,z,450,y,z);const k=i*2;if(i)faces.push(k-2,k-1,k,k,k-1,k+1)})
mesh('sweep','peach',new BufferGeometry().setAttribute('position',new Float32BufferAttribute(bg,3)).setIndex(faces))

// The brush follows a single curling spine. Adjacent bands use identical rings.
const spine=new CatmullRomCurve3([[-2,8,21],[12,12,15],[25,11,16],[36,9,25],[40,8,39],[38,7,51],[30,6,59]].map(p=>new V(...p)))
const brush=surface(64,144,(u,t)=>{
 const q=.5-.5*cos(pi*t),p=spine.getPointAt(q),tangent=spine.getTangentAt(q)
 const a=new V(0,1,0).cross(tangent).normalize(),b=tangent.clone().cross(a)
 const r=(6.8+4.3*q)*Math.sqrt(Math.max(0,1-Math.pow(2*q-1,8)))*(1+.014*cos(5*u+q*3))
 return p.addScaledVector(a,cos(u)*r).addScaledVector(b,sin(u)*r).toArray()
})
const stripes=[0,38,51,63,74,85,96,109,144]
for(let j=1;j<stripes.length;j++){
 const start=stripes[j-1],end=stripes[j],p:number[]=[],idx:number[]=[],lookup=new Map<number,number>()
 const offset=(row:number)=>row===0?0:(row*2-1)*64*3-(row===144?192:0)
 for(const k of brush.index!.array.slice(offset(start),offset(end))){
  if(!lookup.has(k)){lookup.set(k,p.length/3);p.push(...brush.getAttribute('position').array.slice(3*k,3*k+3))}
  idx.push(lookup.get(k)!)
 }
 mesh('brush',j===8?'honey':j%2?'copper':'flame',new BufferGeometry().setAttribute('position',new Float32BufferAttribute(p,3)).setIndex(idx))
}

const body=frame([-5,0,0],[0,0,-.23])
for(const side of [-1,1]){
 const step=frame([side*8,side===-1?-3:2,0],[0,0,side*.21],body)
 oval('haunch','cocoa',[0,0,15],[6.5,6.4,10],step,.87)
 oval('boot','coffee',[0,-2,8.2],[6.75,8.35,4.7],step,.81)
 for(let i=-1;i<=1;i++)oval('toe','coffee',[i*3.1,-8.1+abs(i)*.64,7.3],[2.35,2.56,2.53],step)
}
oval('coat','rust',[0,0,31],[16.6,12.7,19.8],body,.95,([x,y,z])=>[x*(1-z*.014),y,z],64)
oval('bib','cocoa',[0,-6,29],[14.2,8,16.4],body)
oval('collar','deep',[0,0,45],[15,13.4,4.1],body)
ring('neckTrim','lagoon',[0,0,44],14.65,13.2,.52,body)
// Cross-body leather with raised saddle edges
const strap:P[]=[[11,1,45],[11,-7,43],[8,-12,41],[2,-14,37],[-7,-14.6,31],[-14,-12.6,26],[-20,-7,24]]
for(let k=-4;k<=4;k++)line('sling',abs(k)===4?'tan':'leather',strap.map(([x,y,z])=>[x-k*.23,y,z+k*.34]),.55,body)
const bag=frame([-20,-6,24],[.02,.17,-.29],body)
oval('gusset','deep',O,[8.5,4.3,7.8],bag,.38)
oval('pouch','teal',[0,-1,0],[8.35,4,7.5],bag,.39)
oval('flap','lagoon',[0,-4.6,3],[8.55,1.32,4.83],bag,.46)
line('binding','edge',[[-8,-5.17,2],[-7,-5.56,-.42],[-4,-5.55,-1.18],[0,-5.56,-1.38],[4,-5.55,-1.18],[7,-5.56,-.42],[8,-5.17,2]],.18,bag)
oval('tab','leather',[0,-5.91,-1],[1.61,.54,3.1],bag,.45)
oval('snap','gold',[0,-6.45,-.55],[1.08,.45,1.08],bag)
for(const i of [-1,1])oval('rivet','gold',[i*6.4,-5.89,4],[.48,.23,.48],bag)
// The letter tips up toward the light
const mail=frame([-2,-17.7,33],[ -.13,-.17,-.10])
oval('envelope','paper',O,[11.8,.72,7.46],mail,.19,identity,64)
for(const s of [-1,1]){
 line('crease','fold',[[s*11.38,-.69,-7],[s*8,-.74,-4.4],[s*3,-.75,-.65]],.105,mail)
 line('flapEdge','fold',[[s*11.4,-.68,6.94],[s*7,-.75,3.25],[s*2.3,-.75,-.2],[0,-.75,-1]],.17,mail)
}
oval('sealingWax','wax',[0,-.95,-.7],[2.44,.53,2.44],mail,.86,([x,y,z])=>{let w=1+.035*cos(7*Math.atan2(x,z));return [x*w,y,z*w]})
const seal=frame([0,-1.42,-.7],[pi/2,0,0],mail)
ring('sealRim','coral',O,1.84,1.84,.16,seal)
oval('stamp','coral',[0,-.39,.08],[.83,.56,.15],seal)
for(let i=-1;i<=1;i++)oval('stamp','coral',[i*.77,.52-abs(i)*.22,.08],[.27,.36,.16],seal)
for(const s of [-1,1]){
 const h=s===1?35:30
 const arm=frame([s===1?10:-18,-7,h+1],[.94,s*.16,s*.38])
 oval('sleeve','rust',O,[5.4,5.52,10.9],arm)
 oval('forearm','cocoa',[0,0,-5.5],[5.05,5.15,6.96],arm)
 const paw=frame([s===1?9.4:-13.35,-18.1,h],[0,s*.28,s*.12])
 oval('mitten','coffee',O,[4.52,4.25,5.24],paw,.88)
 for(let k=-1;k<=1;k++)oval('digit','coffee',[-s*(1.55-.4*abs(k)),-2.52,k*2.34],[2.77,2.12,1.84],paw)
}
// Widen the lower half of the face. Relief patches follow the same surface.
const head=frame([-5.9,-1,63.2],[.095,-.078,-.19])
const widen=(z:number)=>1-.006*z
oval('head','flame',O,[26.3,19.5,21],head,.93,([x,y,z])=>[x*widen(z),y,z],112)
function front(x:number,z:number){
 const n=2/.93
 return -19.5*pow(Math.max(.001,1-pow(abs(x)/(26.3*widen(z)),n)-pow(abs(z)/21,n)),1/n)
}
function facePatch(label:string,mat:string,x:number,z:number,rx:number,rz:number,d:number,slope:number,lift:number){
 oval(label,mat,O,[rx,d,rz],head,1,([a,b,c])=>{
  const X=x+a,Z=z+c+slope*a
  return [X,front(X,Z)+b-lift,Z]
 },56)
}
for(const s of [-1,1]){
 const ear=frame([s*19,1,14],[0,s*.46,0],head)
 const taper:Map3=([x,y,z])=>[x*(1-.033*z),y,z]
 oval('ear','rust',O,[8.82,5.3,11.75],ear,.75,taper,56)
 oval('earFrost','milk',[0,-2.2,.62],[8.46,3.92,11.34],ear,.76,taper,56)
 oval('earWell','inner',[0,-4.23,.7],[6.18,2.48,8.05],ear,.8,taper)
 oval('earPink','rose',[0,-5.23,-.7],[4.03,1.8,4.94],ear,.9,taper)
 // swept cheek locks
 for(let i=0;i<3;i++){
  const tuft=frame([s*(20.6-i*1.57),-7.35,-4.65-i*3.49],[0,s*(-.28+i*.22),s*.23],head)
  oval('whiskerFan','milk',O,[9.66-i*.84,5.05,4.2],tuft,1,([x,y,z])=>[x,y*(1-s*x*.063),z*(1-s*x*.072)+.014*x*x])
 }
 facePatch('cheek','milk',s*15.35,-7.2,9.35,6.55,1.73,s*.28,.03)
 facePatch('tear','mask',s*11.1,-2.84,6.59,7.53,.85,-s*.47,.22)
 facePatch('brow','milk',s*11.78,6.23+(s===1?.48:0),3.84,1.86,.96,-s*.18,.25)
 const eye=frame([s*10.75,front(10.75,-1.64)-.88,-1.64],[0,0,s*.23],head)
 oval('eyeliner','coffee',[0,.19,.19],[4.76,2.07,5.37],eye)
 oval('amber','iris',O,[4.49,2.51,5.03],eye)
 oval('pupil','eye',[0,-.58,.42],[4.14,2.35,4.52],eye)
 oval('glint','shine',[-1.25,-2.68,2.06],[.92,.47,.96],eye)
 oval('spark','shine',[1.25,-2.79,.32],[.39,.21,.39],eye)
 for(let k=0;k<3;k++){
  const x=s*(17.8+1.62*k),z=-6.15+.62*k+(k===1?-.83:0)
  oval('freckle','honey',[x,front(x,z)-1.62,z],[.56,.51,.48],head,1,identity,20)
 }
}
oval('muzzle','milk',[0,-17.44,-7.86],[11.22,5.22,6.97],head,.89)
oval('buttonNose','nose',[0,-22.46,-4.86],[3.38,1.86,2.16],head,.78,([x,y,z])=>[x*(1+z*.135),y,z])
function lip(x:number,z:number):P{return [x,-17.44-5.22*pow(1-pow(abs(x)/11.22,2/.89)-pow(abs(z+7.86)/6.97,2/.89),.89/2),z]}
const smile=[lip(-4.54,-8.15),lip(-3.3,-9.24),lip(-1.65,-9.35),lip(0,-8.48),lip(1.85,-9.33),lip(3.86,-9.05),lip(5.54,-7.43)]
line('grin','coffee',smile,.36,head)
line('philtrum','coffee',[lip(0,-8.48),lip(0,-7.48),lip(0,-6)],.29,head)
for(const p of [smile[0],smile[6]])oval('dimple','coffee',p,[.48,.44,.45],head)
// Peaked service cap, rolled leather visor and a winged mail badge
const hat=frame([-1,-2,17],[-.09,.14,-.065],head)
drum('hatband','deep',O,[18.55,16.35,3.69],hat,.52)
ring('welt','teal',[0,0,-2.48],18.03,15.96,.54,hat)
oval('visor','deep',[0,-12,-2.53],[17.64,11.41,1.18],hat,.88,([x,y,z])=>[x,y,z-.009*x*x+.1*y],72)
line('visorStitch','teal',Array.from({length:31},(_,i)=>{
 const u=(i-15)*.089,x=16.95*sin(u),y=-10.83*cos(u)
 return [x,y-12,-2.5-.009*x*x+.1*y] as P
}),.27,hat)
oval('crown','teal',[0,.1,4.13],[21.55,18.9,6.42],hat,.82,([x,y,z])=>[x*(1+.016*z),y-.3*z,z],88)
ring('piping','lagoon',[0,-.44,5.48],21.68,18.97,.36,hat)
oval('topButton','gold',[0,-1.8,10.53],[1.55,1.55,.63],hat)
line('braid','gold',Array.from({length:21},(_,i)=>{
 const u=(i-10)*.128
 return [18.67*sin(u),-16.47*cos(u),-1.2+1.1*sin(u)**2] as P
}),.39,hat)
const badge=frame([0,-19.11,3.26],[-.11,0,0],hat)
for(const s of [-1,1])for(let k=0;k<3;k++){
 const wing=frame([s*(5.1-.45*k),.15,1.5-k*1.03],[0,-s*.17,0],badge)
 oval('feather','gold',O,[2.7-k*.44,.52,.55],wing,.62)
}
oval('badge','brass',O,[4.57,1.26,4.57],badge)
oval('badgeField','deep',[0,-.57,0],[3.97,1.05,3.97],badge)
ring('bezel','gold',O,4.13,4.13,.43,frame([0,-.86,0],[pi/2,0,0],badge))
oval('insignia','gold',[0,-1.68,0],[2.73,.33,1.83],badge,.26)
line('engraving','brass',[[-2.57,-2,1.54],[0,-2.03,-.22],[2.57,-2,1.54]],.18,badge)

const target:P=[1,0,43.6]
const scene={version:1,name:'Pip • Special Delivery',generator:'assembly',parameters:{},materials,assets,parts,
 camera:{eye:[1,-390,98],target,span:119},exposure:.18,environment:{strength:.34},
 lights:{
 key:{position:[-72,-84,137],target:[-5,0,48],size:98,height:108,power:179000,color:'#FFF1DB'},
 fill:{position:[78,-80,78],target,size:104,power:65000,color:'#DFEFFF'},
 rim:{position:[46,55,125],target:[0,0,55],size:64,height:76,power:131000,color:'#FFD59C'},
 softbox:{position:[-12,-108,58],target,size:52,height:78,power:20300,color:'#FFF8F2'}
 }}
const settings={backend:'auto',toneMapping:'filmic',normalPolicy:'repair',width:1024,height:1024,samples:64,denoise:true,adaptive:false,label:'Special Delivery'} as const
async function main(){
const studio=openStudio()
try{
 await studio.call('replace',{base:1,label:'Pip',scene:scene as any})
 writeFileSync('scene.json',JSON.stringify(scene))
 console.log('Scene saved',serial,'parts')
 const result=await studio.call('render',settings)
 copyFileSync(result.png,'result.png')
 const {metrics,normalPlan,backend}=result
 writeFileSync('report.json',JSON.stringify({settings,backend,metrics,normalPlan},null,2))
 console.log(backend,metrics,'normal issues',normalPlan?.issues.length)
}finally{studio.close()}
}
main().catch(e=>{console.error(String(e).slice(0,1600));process.exitCode=1})
