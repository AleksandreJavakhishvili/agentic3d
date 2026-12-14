import {openStudio,sceneSchema} from '../../../../src/sdk.js'
import {writeFileSync,copyFileSync} from 'node:fs'
import {join} from 'node:path'
const dir=import.meta.dirname, parts:any={}, assets:any={},materials:any={}
for(const [name,color] of Object.entries({
 rust:'d9491b',ginger:'f86b25',wine:'8d2b1b',cream:'ffebc5',milk:'fff5db',
 cocoa:'41232a',ink:'210f1a',eye:'180e16',spark:'ffffff',blush:'f48a66',
 marine:'075861',teal:'079698',edge:'43c2b2',gold:'ffba50',hide:'934123',
 seam:'ed9851',paper:'fff1cd',wax:'d62531',stone:'f6e4ce',peach:'f6b398'
}))materials[name]={color:'#'+color,kind:name==='gold'?'metal':'matte',
 roughness:name==='eye'?.115:name==='gold'?.24:name==='peach'?.86:.42}

let serial=0
function put(name:string,material:string,position:number[],dimensions:number[],rotation=[0,0,0],parent?:string,shape='sphere'){
 const id=name+(++serial)
 parts[id]={material,position,dimensions,rotation,parent,...(assets[shape]?{shape:'mesh',asset:shape}:{shape})}
 return id
}
const {sin,cos,PI,abs,sign,pow}=Math
function rings(name:string,n:number,m:number,f:any){
 const positions:number[]=[],indices:number[]=[]
 for(let i=0;i<=n;i++)for(let j=0;j<m;j++){
  positions.push(...f(i/n,2*PI*j/m))
  if(i<n){
   const a=i*m+j,b=i*m+(j+1)%m
   indices.push(a,b,a+m,b,b+m,a+m)
  }
 }
 assets[name]={positions,indices}
}
function form(name:string,e:number,taper=0,h=e){
 const p=(v:number,k=e)=>sign(v)*pow(abs(v),k)
 rings(name,36,56,(u:number,a:number)=>{
  const b=(u-.5)*(PI-.001),z=p(sin(b)),r=p(cos(b))*(1-taper*z)
  return [r*p(cos(a),h),r*p(sin(a),h),z]
 })
}
form('soft',.84,.105,.93)
form('leaf',.88,.56)
form('case',.33,0,.32)
form('coin',.18,0,1)
form('cap',.62,-.22,1)
const R=(y:number)=>[0,y,0]
function line(mat:string,a:number[],b:number[],r:number,parent?:string,depth=r){
 const [x,y,z]=b.map((v,i)=>v-a[i])
 return put('trim',mat,b.map((v,i)=>(v+a[i])/2),[r,depth,Math.hypot(x,z)+r*.45],R(Math.atan2(x,z)*180/PI),parent,'case')
}
// Swept brush with slightly scalloped band edges
function brush(t:number){
 const s=1-t
 return [.12*s**3+3*2.55*s*s*t+3*3.22*s*t*t+2.23*t**3,
  .83*s**3+3*.36*s*s*t+3*2.03*s*t*t+4.16*t**3]
}
const stops=[0,.21,.326,.44,.548,.647,.74,.83,1]
for(let k=0;k<8;k++){
 const name='stripe'+k
 rings(name,18,48,(u:number,a:number)=>{
  let t=stops[k]*(1-u)+stops[k+1]*u
  t+=.009*sin(3*a+.5)*sin(PI*t)
  const [x,z]=brush(t),[X,Z]=brush(t+.0001)
  const r=(.32+.405*sin(PI*t*.81))*Math.sqrt(1-t**9*.99999)
  const d=r*cos(a)/Math.hypot(X-x,Z-z)
  return [x+d*(Z-z),.73+r*sin(a),z-d*(X-x)]
 })
 const p=assets[name].positions
 const axes=[0,1,2].map(j=>p.filter((_:number,i:number)=>i%3===j))
 put('brush',['wine','ginger','rust','ginger','wine','ginger','rust','cream'][k],
 axes.map(v=>(Math.max(...v)+Math.min(...v))/2),axes.map(v=>Math.max(...v)-Math.min(...v)),R(0),undefined,name)
}
put('pedestal','stone',[.34,0,.145],[4.94,4.94,.29],R(0),undefined,'coin')
put('inlay','gold',[.34,0,.104],[4.947,4.947,.037],R(0),undefined,'cylinder')
put('studio','peach',[0,0,-.1],[180,180,.2],R(0),undefined,'box')
put('tummy','cocoa',[0,0,1.77],[2,1.58,2.2],R(-6),undefined,'soft')
put('mantle','rust',[-.06,0,2.27],[1.98,1.61,1.34])
put('bib','cream',[-.08,-.67,2.28],[1.24,.42,1.26],R(177),undefined,'leaf')
for(const s of [-1,1]){
 put('leg','cocoa',[.59*s,.09*s,.95],[.81,.95,1.22],R(-s*13))
 put('boot','cocoa',[.69*s,-.18+.16*s,.59],[.94,1.2,.65],[0,0,s*19],undefined,'soft')
 for(let j=-1;j<=1;j++)put('toe','cocoa',[.84*s+j*.2,-.61+.16*s+.05*j*s,.551],[.31,.33,.33])
}
// Leather sling
line('hide',[-.93,-.73,2.7],[.99,-.86,1.36],.26,undefined,.13)
line('seam',[-.92,-.81,2.61],[.91,-.94,1.33],.025)
const bag=put('pouch','marine',[1.165,-.57,1.367],[1.29,.63,1.13],[0,9,23],undefined,'case')
function child(parent:string){
 return (m:string,x:number,y:number,z:number,w:number,d:number,h:number,shape='sphere',angle=0)=>
 put(m,m,[x,y,z],[w,d,h],R(angle),parent,shape)
}
const B=child(bag)
B('teal',0,-.31,.214,1.345,.209,.692,'case')
B('edge',0,-.411,-.033,1.132,.031,.036,'case')
B('hide',0,-.439,-.117,.258,.088,.466,'case')
B('gold',0,-.497,-.151,.186,.065,.186)
for(const s of [-1,1])B('gold',s*.54,-.4,.365,.088,.055,.088)
put('sleeve','rust',[-1,-.28,2.04],[.74,.86,1.13],R(26))
put('sleeve','rust',[.913,-.47,2.237],[.76,.83,1.01],R(-33))
put('arm','cocoa',[.762,-.883,2.062],[.68,.67,1.08],R(61))
const letter=put('envelope','paper',[-.367,-1.074,1.894],[1.58,.126,.986],[-9,-11,1],undefined,'case')
const L=child(letter)
for(const s of [-1,1]){
 line('seam',[s*.748,-.065,.431],[0,-.065,-.108],.023,letter)
 line('seam',[s*.741,-.064,-.428],[s*.23,-.064,.044],.014,letter)
}
L('wax',0,-.1,-.093,.345,.107,.339)
L('gold',0,-.16,-.087,.133,.021,.133,'case',45)
for(const s of [-1,1]){
 const x=s<0?-1.096:.386,z=s<0?1.636:2.106
 put('mitten','cocoa',[x,-1.143,z],[.625,.554,.645],R(20*s))
 for(let j=-1;j<=1;j++)put('finger','cocoa',[x-s*.106,-1.325,z+j*.143],[.38,.224,.207],R(-s*12))
}
// Mask
const head=put('Pip','ginger',[-.14,-.053,3.943],[3.69,2.727,2.754],[0,-5,3],undefined,'soft')
const H=child(head)
for(const s of [-1,1]){
 H('cream',s*1.401,.044,.947,1.17,.78,1.665,'leaf',s*31)
 H('rust',s*1.402,-.057,.959,1.065,.743,1.546,'leaf',s*31)
 H('cocoa',s*1.435,-.278,1.016,.793,.446,1.152,'leaf',s*31)
 H('blush',s*1.398,-.414,.984,.56,.238,.78,'leaf',s*31)
 H('rust',s*1.51,-.281,-.131,1.024,.92,1.44,'leaf',s*68)
 H('cream',s*1.156,-.887,-.427,.894,.79,1.938,'leaf',s*69)
 H('cream',s*1.14,-.747,-.71,.665,.666,1.443,'leaf',s*99)
 H('wine',s*.784,-1.103,-.105,.901,.472,1.137,'leaf',-s*15)
 H('cream',s*.832,-1.155,.574,.513,.229,.293,'sphere',s*19)
 H('eye',s*.746,-1.277,.014,.607,.395,.735)
 H('spark',s*.746-.071,-1.455,.142,.119,.058,.119)
 H('spark',s*.746+.072,-1.471,.052,.047,.023,.047)
 H('blush',s*1.166,-1.28,-.395,.296,.078,.143)
}
H('cream',0,-1.174,-.617,1.64,.739,.986,'soft')
H('milk',0,-1.379,-.392,1.167,.472,.611)
H('ink',0,-1.616,-.29,.395,.201,.259,'leaf',180)
for(let i=0;i<=30;i++){
 const t=i/30,x=-.303+.704*t,z=-.665+.116*(2*t-1)**2+.073*t
 H('ink',x,-1.546+.205*x*x,z,.061,.062,.06)
}
H('ink',.398,-1.52,-.476,.092,.065,.092)
// Tilted service cap with enamel wing pin
const hat=put('crown','teal',[-.114,-.373,1.294],[2.394,1.993,.839],[8,13,-4],head,'cap')
const C=child(hat)
C('marine',0,-.011,-.286,2.244,1.951,.305,'coin')
C('gold',0,-.018,-.193,2.266,1.969,.055,'coin')
C('marine',0,-.762,-.404,2.279,1.737,.155)
C('teal',0,-.756,-.372,2.28,1.736,.132)
C('gold',0,0,.43,.24,.24,.102)
C('gold',0,-1,.057,.591,.154,.591)
C('marine',0,-1.072,.057,.465,.055,.465)
C('gold',0,-1.11,.056,.308,.036,.202,'case')
for(const s of [-1,1]){
 line('hide',[0,-1.133,.034],[s*.133,-1.133,.133],.019,hat)
 for(let j=0;j<3;j++)C('gold',s*(.411-.032*j),-.981,.115-.081*j,.334-.05*j,.086,.052,'case',-s*9)
}
const target=[.32,0,2.81]
const light=(position:number[],power:number,size:number,color:string)=>({position,power,size,color,target})
const scene=sceneSchema.parse({version:1,name:'Pip • First Class',generator:'assembly',parameters:{},parts,assets,materials,
 camera:{eye:[5.52,-19,6.6],target,span:7.72},environment:{strength:.38},exposure:0,
 lights:{key:light([-5,-6,10],1100,5.8,'#fff2df'),fill:light([5,-5,6],454,5,'#e6f3ff'),rim:light([2,4,8],1020,4,'#ffdbad')}})
writeFileSync(join(dir,'scene.json'),JSON.stringify(scene))
const app=openStudio()
try{
 const {revision:base}=await app.call('inspect',{})
 await app.call('replace',{base,label:'Pip',scene})
 const result=await app.call('render',{width:1024,height:1024,samples:64,backend:'metal',denoise:true,toneMapping:'filmic'})
 copyFileSync(result.png,join(dir,'result.png'))
}finally{app.close()}
