// Run with node --import tsx make.ts
import { compose } from '../../../src/compose.js'
const {mat,add,box,tube,bandedTube,light,save}=compose('Cove • 02')
type V=[number,number,number]
const oxblood=mat('Oxblood enamel','#821c26',.225,'matte',{scale:.45,roughness:.07})
const brass=mat('Satin brass','#dda85b',.29,'metal',{scale:.28,roughness:.26,bump:.045})
const edge=mat('Turned brass','#f2c57a',.19,'metal')
const dark=mat('Blackened bronze','#483322',.36,'metal')
const rubber=mat('Graphite','#192323',.6)
const milk=mat('Porcelain','#fff0ce',.33)
const opal=mat('Opal glass','#fffaf0',.23)
const floor=mat('Linen','#ecdfc8',.76)
const plus=(p:V,q:V,s=1):V=>p.map((v,i)=>v+q[i]*s) as V
const mix=(a:V,b:V,t:number)=>plus(a,plus(b,a,-1),t)
const curve=(a:V,b:V,c:V,d:V)=>Array.from({length:25},(_,i)=>{
 const t=i/24
 return mix(mix(mix(a,b,t),mix(b,c,t),t),mix(mix(b,c,t),mix(c,d,t),t),t)
})
const X:V=[1,0,0],Y:V=[0,1,0],Z:V=[0,0,1]
function turn(p:V,n:V,profile:[number,number,string?][],m:string){
 let finish=m
 bandedTube(profile.slice(1).map(v=>finish=v[2]??finish),profile.map(v=>plus(p,n,v[0])),profile.map(v=>v[1]))
}
function bead(m:string,p:V,u:V,v:V,r:number,w:number){
 tube(m,Array.from({length:97},(_,i)=>{let a=Math.PI*i/48;return plus(plus(p,u,r*Math.cos(a)),v,r*Math.sin(a))}),w)
}
box(floor,[0,0,-5],[5000,5000,10],1)
const foot:V=[-54,0,0],A:V=[-54,0,63],B:V=[-186,0,236],C:V=[53,0,350]
turn(foot,Z,[[0,81],[2.5,82],[3,87,dark],[4,89,brass],[6,89],[7,90,oxblood],[11,90],[14,89],[17,86],[19,81],[21,72],[23,55],[24,24],[25,21]],rubber)
turn(foot,Z,[[24,22],[26,22,edge],[28,20],[30,17,brass],[36,16],[37,15,dark],[39,15,edge],[40,13,oxblood],[62,13]],brass)
bead(brass,plus(foot,Z,23.7),X,Y,38,.8)
// Dimmer spindle follows the slope of the front shoulder.
const radial:V=[.75,-Math.sqrt(1-.75**2),0]
const tilt=Math.atan(2/17)
const axis=plus(plus([0,0,0],Z,Math.cos(tilt)),radial,Math.sin(tilt))
const spindle=plus(plus(foot,radial,59),Z,23-8/17)
const right:V=[-radial[1],radial[0],0]
const outward=plus(plus([0,0,0],radial,Math.cos(tilt)),Z,-Math.sin(tilt))
function dialPoint(angle:number,r:number,h:number){
 return plus(plus(plus(spindle,axis,h),outward,r*Math.cos(angle)),right,r*Math.sin(angle))
}
turn(spindle,axis,[[-2,15],[1,15],[1.6,14,edge],[2,12,dark],[3,12],[3.6,13,brass],[11,13],[12,12,edge],[12.4,11,brass]],dark)
for(let i=0;i<28;i++){
 const a=i*Math.PI/14
 tube(edge,[dialPoint(a,13.2,4),dialPoint(a,13.2,10.6)],.9)
}
const center=-Math.PI*30/180,step=Math.PI*40/180
tube(rubber,[dialPoint(center+step,3,12.4),dialPoint(center+step,11.4,12.4)],1.15)
// Flush brass studs follow the changing radius of the spun base.
for(let i=-2;i<=2;i++){
 const p=dialPoint(center+i*step,21,0)
 const r=Math.hypot(p[0]-foot[0],p[1])
 p[2]=r>72?21-(r-72)*2/9:23-(r-55)*2/17
 add('sphere',edge,p,[4.3,4.3,2.6])
}
// Forked lower link and central upper spar
function rail(p:V,q:V,y:number,w:number,h:number){
 const angle=-Math.atan2(q[2]-p[2],q[0]-p[0])*180/Math.PI
 const mid=plus(mix(p,q,.5),Y,y)
 const length=Math.hypot(q[2]-p[2],q[0]-p[0])
 box(oxblood,mid,[length,w,h],3,[0,angle,0])
}
for(const y of [-14,14])rail(A,B,y,8,15)
rail(B,C,0,17,18)
for(const t of [.16,.84]){
 const p=mix(A,B,t)
 turn(p,Y,[[-19,4],[-18,4],[-10,3],[10,3],[18,4],[19,4]],brass)
}
function hinge(p:V,r:number,w:number){
 turn(p,Y,[[-w,r-2],[-w+2,r],[w-2,r],[w,r-2]],oxblood)
 for(const s of [-1,1]){
 const n:V=[0,s,0]
 turn(p,n,[[w-.5,r*.79],[w+1,r*.79],[w+1.4,r*.69,edge],[w+4,r*.69,brass],[w+5,r*.61,edge],[w+5.2,r*.37,dark],[w+6,r*.32,brass],[w+6.8,r*.29]],dark)
 box(dark,plus(p,n,w+6.81),[r*.44,.18,1.15],.08,[0,-35,0])
 }
}
hinge(A,19,20);hinge(B,17,20);hinge(C,14,15)
// Swivel, socket and spun bell in local coordinates
const u:V=[.6,.8,0],v:V=[.48,-.36,.8],n:V=[.64,-.48,-.6]
const head=(s:number)=>plus(C,n,s)
turn(C,n,[[10,8],[17,8],[19,11,edge],[23,11,brass],[24,9,dark],[26,9],[27,14,brass],[30,16],[33,16],[34,20,oxblood],[37,24],[41,25],[63,25],[64,26,edge],[67,26,brass],[68,25,dark],[70,25]],brass)
turn(C,n,[[69,23],[71,30],[75,37],[81,43],[89,48],[99,52],[111,56],[124,61],[136,67],[147,74],[148,75],[149,75,milk]],oxblood)
for(let i=0;i<14;i++){
 bead(milk,head(149+i*2),u,v,72+i*1.69,3.1)
 bead(oxblood,head(148+i*2),u,v,74+i*1.72,2.55)
}
bead(edge,head(175),u,v,97,2.7)
turn(C,n,[[148,37],[150,37],[152,34],[153,29]],milk)
add('sphere',opal,head(151),[56,56,56])
// Fabric flex
tube(rubber,[...curve([-132,0,10],[-180,0,10],[-161,-44,3],[-216,-42,3]),...curve([-216,-42,3],[-264,-40,3],[-261,48,3],[-405,53,3]).slice(1)],2.9)
turn([-54,0,10],[-1,0,0],[[87,6],[94,6],[101,4]],rubber)
light([-315,-410,620],385,310)
light([355,-100,360],300,115)
light([25,340,490],245,245,'#fff2dc')
console.log(await save([335,-1000,458],[10,0,172],523,{samples:192,autoExposure:true}))
