import {compose} from '../../../../src/compose.js'
const {mat,add,tube,light,save}=compose('Pip • Air Mail')
type V=[number,number,number]
const pi=Math.PI, {sin,cos}=Math
for(const [m,c] of Object.entries({
 clay:'#EFA783',stone:'#FFE4BD',edge:'#DB9A65',fox:'#DC5220',ginger:'#F37324',
 stripe:'#9C311D',mask:'#AB351B',cream:'#FFF0CE',milk:'#FFFAEA',ear:'#5D2926',
 cocoa:'#422127',boot:'#301C22',teal:'#00777C',sea:'#099798',night:'#073C49',
 mint:'#49C6B8',hide:'#843B21',tan:'#BC632F',paper:'#FFDFAC',wax:'#CF2032'
}))mat(m,c,.43)
mat('gold','#FFB634',.26,'metal')
mat('eye','#180F19',.12)
mat('nose','#28141A',.26)
const zero:V=[0,0,0]
function ball(m:string,p:V,d:V,r:V=zero){add('sphere',m,p,d,r)}
function box(m:string,p:V,d:V,b:number,r:V=zero){add({kind:'roundedBox',size:d,radius:b},m,p,d,r)}
function path(m:string,f:(u:number)=>V,w:number|((u:number)=>number),n=28){
 const a=Array.from({length:n+1},(_,i)=>i/n)
 tube(m,a.map(f),typeof w==='number'?w:a.map(w))
}
function curve(m:string,pts:V[],w:number|((u:number)=>number)){
 path(m,u=>{
 let p=pts
 while(p.length>1)p=p.slice(1).map((q,i)=>q.map((v,j)=>p[i][j]*(1-u)+v*u) as V)
 return p[0]
 },w)
}
function frame([x,y,z]:V,a:number){
 let c=cos(a*pi/180),s=sin(a*pi/180)
 return (i:number,j:number,k:number):V=>[x+c*i+s*k,y+j,z-s*i+c*k]
}
add('box','clay',[0,0,-.06],[200,200,.12])
add('cylinder','edge',[.16,0,.06],[4.94,4.94,.12])
add('cylinder','stone',[.16,0,.164],[5.06,5.06,.185])
for(let j=0;j<4;j++)path('stone',u=>{let t=(j+u)/4;return [.16+2.49*cos(2*pi*t),2.49*sin(2*pi*t),.22]},.044,30)

// A sweeping plume with broad, tapered rings
function plume(t:number):V{
 let a=-1.72+2.94*t
 return [1.13+1.09*cos(a),.61+.17*cos(pi*t),1.94+1.12*sin(a)]
}
function fluff(t:number){return .278+.224*sin(t*pi*.87)-.34*Math.pow(t,13)}
let cuts=[0,.155,.277,.42,.538,.673,.79,.882,1]
;['stripe','ginger','stripe','ginger','stripe','ginger','stripe','cream'].forEach((m,i)=>{
 const u=(t:number)=>cuts[i]+(cuts[i+1]-cuts[i]+.002)*t
 path(m,t=>plume(u(t)),t=>fluff(u(t)),12)
})
ball('cream',plume(1),[.23,.18,.18])
// Feet and pear-shaped coat
for(let s of [-1,1]){
 ball('cocoa',[s*.48,0,.88],[.685,.79,1.09],[0,-s*13,0])
 ball('boot',[s*.56,s*.13-.18,.492],[.79,1.05,.51],[0,0,s*22])
 for(let i of [-1,0,1])
 ball('boot',[s*.67+i*.155,s*.13-.544+s*i*.063,.45],[.256,.313,.285])
}
ball('fox',[0,0,1.68],[1.89,1.51,1.94],[0,-6,0])
ball('cocoa',[.01,-.31,1.48],[1.58,1.02,1.44])
ball('cream',[-.07,-.57,2.04],[1.12,.58,1])
// Crossbody leather
for(let i of [0,1]){
 curve(i?'tan':'hide',[[.78,-.17-i*.043,2.32],[.53,-1.16-i*.043,2.08],[-.55,-.92-i*.043,1.68],[-1,-.51-i*.043,1.38]],i?.085:.123)
}
ball('cocoa',[-.83,-.32,1.99],[.61,.72,.97],[19,27,0])
ball('cocoa',[.855,-.38,1.86],[.63,.74,1.04],[-21,-20,0])
// Satchel
let B=frame([-1.04,-.64,1.14],12)
function bag(m:string,y:number,z:number,d:V,b:number){box(m,B(0,y,z),d,b,[0,12,0])}
bag('night',0,0,[1.015,.57,.91],.149)
bag('teal',-.06,.01,[1,.555,.886],.14)
bag('night',-.27,.176,[1.027,.22,.53],.105)
bag('sea',-.288,.197,[1.036,.226,.502],.108)
for(let i=-5;i<=5;i++)box('mint',B(i*.077,-.403,.041),[.043,.013,.017],.006,[0,12,0])
bag('hide',-.389,-.055,[.202,.09,.37],.044)
ball('gold',B(0,-.45,-.075),[.158,.074,.158])
ball('hide',B(0,-.492,-.075),[.056,.02,.056])
for(let s of [-1,1])ball('gold',B(.388*s,-.395,.28),[.062,.027,.062])
// Envelope
let L=frame([.18,-.983,1.63],-13)
box('paper',L(0,0,0),[1.2,.112,.786],.046,[0,-13,0])
box('cream',L(0,-.044,0),[1.178,.054,.762],.025,[0,-13,0])
for(let s of [-1,1]){
 tube('paper',[L(s*.57,-.072,-.36),L(s*.135,-.072,-.033)],.012)
 tube('tan',[L(s*.57,-.072,.315),L(0,-.072,-.106)],.011)
 tube('milk',[L(s*.57,-.074,.339),L(0,-.074,-.082)],.018)
}
ball('wax',L(0,-.1,-.072),[.312,.096,.29])
ball('wax',L(0,-.14,-.072),[.236,.049,.222])
for(let s of [-1,1])ball('gold',L(s*.031,-.168,-.07),[.084,.023,.138],[0,32*s-13,0])
// mittens
ball('boot',[.8,-.89,1.61],[.588,.604,.592])
for(let i=0;i<3;i++)ball('boot',[.69+i*.098,-1.115,1.74-i*.116],[.247,.203,.226])
ball('boot',[-.738,-.93,1.978],[.518,.552,.519])
for(let i=0;i<3;i++)ball('boot',[-.889+i*.133,-1.105,1.92+i*.04],[.21,.202,.248])

// Head
const H=frame([-.214,-.04,3.368],-6)
function h(m:string,x:number,y:number,z:number,w:number,d:number,l:number,a=0){
 ball(m,H(x,y,z),[w,d,l],[0,a-6,0])
}
for(let s of [-1,1]){
 const poly: [number,number][]=[[-.51,-.41],[-.53,-.2],[-.35,.09],[.12,.505],[.255,.56],[.37,.54],[.454,.43],[.518,.088],[.49,-.253],[.38,-.452],[0,-.54]]
 for(let i=0;i<3;i++){
 let w=[1.05,.92,.694][i]
 add({kind:'extrude',polygon:(s===1?poly:poly.slice().reverse()).map(([x,y])=>[s*x,y] as [number,number]).reverse(),depth:.39,bevel:i==2?.08:.113},
 ['fox','cream','ear'][i],H(s*1.138,-.025-i*.104,.974),[w,[.5,.436,.351][i],w*1.1],[90,-6,0])
 }
 h('ginger',s*1.15,-.394,.858,.211,.082,.36,s*32)
}
h('fox',0,0,0,3.18,2.282,2.465)
h('ginger',0,-.09,.182,2.94,2.151,2.103)
for(let s of [-1,1]){
 h('fox',s*1.065,-.184,-.206,1.165,1.36,1.257)
 // masks
 h('mask',s*.726,-.892,-.102,.922,.425,1.136,-s*21)
 h('cream',s*.978,-.808,-.487,1.026,.554,.686,-s*15)
 for(let i=0;i<2;i++){
 curve('cream',[H(s*.79,-.946,-.53-i*.085),H(s*1.381,-.851,-.442-i*.369),H(s*(1.787-.135*i),-.53,-.137-i*.537)],t=>.013+.304*(1-t*t))
 }
 h('cream',s*.69,-1.024,.495,.461,.167,.242,s*16)
 h('eye',s*.675,-1.065,.015,.501,.284,.59)
 h('milk',s*.675-.064,-1.202,.116,.112,.035,.112)
 h('milk',s*.675+.077,-1.202,.021,.041,.02,.041)
}
h('cream',0,-.834,-.609,1.498,.706,.822)
h('milk',0,-1.073,-.398,1.234,.599,.755)
h('nose',0,-1.369,-.215,.379,.183,.232)
h('nose',0,-1.371,-.266,.267,.159,.182)
function smile(t:number):V{
 let x=(t-.5)*.685,z=-.555+.132*(2*t-1)**2+.047*t
 return H(x,-1.073-.3*Math.sqrt(1-(x/.617)**2-((z+.398)/.378)**2),z)
}
path('ear',smile,.026)
for(let t of [0,1])ball('ear',smile(t),[.06,.048,.063])
for(let s of [-1,1])for(let i=0;i<3;i++)
 h('tan',s*(.388+i*.056),-1.311+i*.024,-.301-(i%2)*.065,.035,.028,.035)

// Peaked service cap
let C=frame([-.39,-.156,4.492],5)
function cap(m:string,y:number,z:number,w:number,d:number,l:number){
 ball(m,C(0,y,z),[w,d,l],[0,5,0])
}
cap('night',0,-.011,2.23,1.968,.616)
cap('teal',0,.136,2.484,2.131,.721)
cap('sea',-.074,.245,2.561,2.207,.654)
cap('night',-.728,-.047,2.236,1.394,.181)
cap('teal',-.741,-.016,2.208,1.392,.166)
cap('gold',-.077,.578,.198,.191,.089)
path('gold',t=>{
 let a=(t-.5)*2.35
 return C(1.13*sin(a),-1.059*cos(a)-.056,.089+.067*a*a)
},.026)
for(let s of [-1,1]){
 ball('gold',C(s*1.036,-.534,.153),[.134,.108,.134])
 for(let i=0;i<3;i++)box('gold',C(s*(.267-.027*i),-1.157,.32-.056*i),[.233-.053*i,.048,.041],.019,[0,5,0])
}
cap('night',-1.173,.266,.465,.095,.46)
cap('gold',-1.224,.266,.394,.076,.394)
box('night',C(0,-1.265,.266),[.243,.023,.171],.01,[0,5,0])
tube('gold',[C(-.117,-1.282,.335),C(0,-1.282,.252),C(.117,-1.282,.335)],.014)

light([-4,-5,8],4.5,790,'#FFF0DE')
light([4,-4,5],4,365,'#E1F2FF')
light([2,3,7],3,910,'#FFCF91')
await save([3.45,-19,6.68],[.127,0,2.56],6.39)
