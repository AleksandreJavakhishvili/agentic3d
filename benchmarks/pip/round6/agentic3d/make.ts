import {compose} from '../../../../src/compose.js'
const {mat,add,tube,box,skin,light,save}=compose('Pip')
type V=[number,number,number]
const rust=mat('Persimmon','#d95722'), fire=mat('Marmalade','#f57b30'), wine=mat('Cinnamon','#9f321f'),
 milk=mat('Vanilla','#fff0ca'), white=mat('Porcelain','#fffdf6'), peach=mat('Apricot','#f99969'),
 sable=mat('Chocolate','#452327'), paw=mat('Espresso','#301d24'), ear=mat('Rosewood','#743039'),
 ink=mat('Obsidian','#160f19',.11), nose=mat('Bean','#291922',.25),
 sea=mat('Lagoon','#087974'), pine=mat('DeepSea','#063f48'), edge=mat('Jade','#21a099'),
 gold=mat('HoneyBrass','#efa332',.26,'metal'), shine=mat('Champagne','#ffda73',.28,'metal'),
 hide=mat('Saddle','#934421'), welt=mat('Toffee','#c67737'), paper=mat('Parchment','#ffebbc'),
 fold=mat('Manila','#dba469'), wax=mat('Vermilion','#ca2b23',.28)
function ball(m:string,p:V,d:V,r:V=[0,0,0]){add('sphere',m,p,d,r)}
function disc(m:string,p:V,d:number,h:number,r:V=[0,0,0]){add('cylinder',m,p,[d,d,h],r)}
function frame(x:number,y:number,z:number,a:number){
 const c=Math.cos(a*Math.PI/180),s=Math.sin(a*Math.PI/180)
 return (u:number,v:number,w:number):V=>[x+c*u+s*w,y+v,z-s*u+c*w]
}
function arc(m:string,p:V[],r:number|number[]){
 tube(m,p,r)
 for(const i of [0,p.length-1]){
  const d=2*(typeof r==='number'?r:r[i])
  ball(m,p[i],[d,d,d])
 }
}
const stone=mat('Alabaster','#f7dfbd',.62)
box(mat('Cyclorama','#f5ae91',.82),[0,0,-6],[3000,3000,12],1)
disc(stone,[4,0,3.3],70*2,6.6)
disc(gold,[4,0,1.6],140.2,.64)
disc(stone,[4,0,6.8],138.6,.65)

// Tail, smoothly sampled through the turns. Separate rings meet on a shared normal.
const knots=[
 [7,15,28,9],[26,20,23,12],[44,22,25,14],[58,21,35,16],
 [65,19,49,17],[66,16,64,17.8],[62,14,78,17],[54,13,90,14.6]]
function sample(t:number){
 const i=Math.floor(t),f=t-i
 const [a,b,c,d]=[-1,0,1,2].map(j=>knots[Math.max(0,Math.min(7,i+j))])
 return b.map((x,k)=>x+.5*f*(c[k]-a[k]+f*(2*a[k]-5*x+4*c[k]-d[k]+f*(3*(x-c[k])+d[k]-a[k]))))
}
for(let i=0;i<7;i++){
 const pts:V[]=[],rs:number[]=[]
 for(let j=0;j<=12;j++){
  const [x,y,z,r]=sample(i+j/12)
  pts.push([x,y,z]);rs.push(r)
 }
 tube([wine,rust,fire,wine,fire,wine,fire][i],pts,rs)
}
ball(fire,[54,13,90],[29.25,29.25,29.25])
ball(fire,[49,13,94],[19,22,25],[0,-48,0])

// Weight on the near foot
for(const s of [-1,1]){
 const x=s<0?-18:16,y=s<0?2:-5
 arc(sable,[[s*11,1,34],[x,y,20]],10.4)
 ball(paw,[x,y-5,14.6],[24,31,16.4],[0,0,s*19])
 for(let i=-1;i<=1;i++)
  ball(paw,[x+s*4+i*5.6,y-16+s*i*1.7,13.5],[8.9,9.6,10.6])
}
ball(sable,[0,0,48],[54,43,63],[0,-5,0])
ball(ear,[0,-12,55],[42,21,43])
ball(rust,[-2,0,70],[55,44,28])
// Crossbody strap and rolled edges
for(let k=-3;k<=3;k++){
 const q=k*.86
 arc(Math.abs(k)==3?welt:hide,[[17+q,2,75+q],[19+q,-11,70+q],[14+q,-19,64+q],
 [4+q,-22,56+q],[-10+q,-21,46+q],[-26+q,-14,37+q]],1.24)
}
const B=frame(-31,-13,37,-13)
box(pine,B(0,0,0),[31,15,28],4,[0,-13,0])
box(sea,B(0,-2,0),[30,14,27],3.7,[0,-13,0])
box(pine,B(0,-8,5),[31,5,16],2.45,[0,-13,0])
box(sea,B(0,-9,6),[31.4,5,15.5],2.45,[0,-13,0])
box(hide,B(0,-12,-2),[6,2.4,11],1.15,[0,-13,0])
ball(gold,B(0,-13.5,-3),[5,2,5])
for(let i=-4;i<=4;i++)if(i)
 box(edge,B(i*3,-11.55,1.4),[1.6,.45,.53],.2,[0,-13,0])
// Sleeves
for(const s of [-1,1]){
 const z=s<0?50:46
 arc(sable,[[s*19,-3,61],[s*25,-12,55],[s*26,-19,z+1],[s*20,-27,z]],8.4)
}
// Mail
const L=frame(1,-29,50,-10)
box(paper,L(0,0,0),[42,3.6,26],1.25,[0,-10,0])
for(const s of [-1,1]){
 arc(fold,[L(s*20,-1.79,-11.5),L(s*5,-1.8,-.5)],.34)
 arc(fold,[L(s*20,-1.8,11.4),L(s*3,-1.8,-1.4),L(0,-1.8,-2.4)],.52)
 arc(white,[L(s*19.6,-1.83,12),L(s*3,-1.85,-.6)],.38)
}
ball(wax,L(0,-2.4,-2),[10,3.5,10])
disc(wine,L(0,-4,-2),7,.6,[90,0,0])
ball(wax,L(0,-4.45,-2.6),[3.7,.9,3])
for(let i=-1;i<=1;i++)ball(wax,L(i*1.6,-4.45,-.5-Math.abs(i)*.45),[1.3,.8,1.5])
for(const s of [-1,1]){
 const z=s<0?2:-6
 ball(paw,L(s*19,-3,z),[14,12,15])
 for(let i=-1;i<=1;i++)
  ball(paw,L(s*(15.4+i*i),-6,z+3.8*i),[9,6,5.6],[0,s*12,0])
}

// Head
const H=frame(-6,-3,101,-6)
function face(m:string,x:number,y:number,z:number,w:number,d:number,h:number,a=0){
 ball(m,H(x,y,z),[w,d,h],[0,a-6,0])
}
for(const s of [-1,1]){
 for(const [m,y,r] of [[milk,1,12.5],[ear,-5,9.4],[peach,-8,5.6]] as const){
  const p=[H(s*27,y,23),H(s*32,y,30),H(s*36,y,39)]
  arc(m,p,[r*1.17,r,r*.54])
 }
}
face(rust,0,0,0,87,65,71)
face(fire,0,-11,5,72,44,53)
for(const s of [-1,1]){
 face(rust,s*31,-5,-6,29,39,36,s*25)
 // Swept cream sideburns
 face(milk,s*24,-18,-13,38,22,24,-s*17)
 for(const [x,y,z,r] of [[46,-12,-3,8],[44,-12,-15,7],[36,-12,-25,6]]){
  arc(milk,[H(s*27,-18,-13),H(s*(x*.56+12),-16,(z-13)*.5),H(s*x,y,z)],[r*1.28,r,1.15])
 }
 face(wine,s*18,-26,0,21,12,24,-s*18)
 face(milk,s*12,-30,-7,9,7,18,-s*30)
 face(ink,s*18,-31,1,14.4,10.5,17)
 face(white,s*18-1.7,-35.8,4.1,3.7,1.5,3.7)
 face(white,s*18+2.2,-36,-.9,1.35,.72,1.35)
 face(milk,s*17,-26.6,15+(s>0?1:0),13,6.2,7.2,s*19)
 face(peach,s*28,-28.3,-9,8,2.5,3.7,-s*12)
}
face(milk,0,-26,-14,34,20,23)
face(sable,1,-35.5,-14,14,3,8,-8)
face(peach,1,-36.8,-15.6,7,1.45,3.5)
for(const s of [-1,1])face(milk,s*5.6,-32,-9,17,12,12,-s*10)
face(nose,0,-38,-5.6,11.5,7,7.7)
face(nose,0,-38,-7,7.8,6,6)
face(milk,-1.6,-41.25,-4.5,3,.65,1.1)

// Peaked cap
const C=frame(-3,-5,130,9)
disc(pine,C(0,0,0),56,9,[0,9,0])
disc(gold,C(0,0,-2),56.6,1.1,[0,9,0])
ball(pine,C(0,-18,-4),[61,41,5],[5,9,0])
ball(sea,C(0,-18,-3),[60,40,4.5],[5,9,0])
ball(sea,C(1,0,6),[68,61,25],[0,9,0])
ball(edge,C(1,0,17.8),[8,8,3],[0,9,0])
for(const s of [-1,1]){
 for(let i=0;i<3;i++)
  box(gold,C(s*(9-i),-28,6-i*1.8),[10-i*2,2,1.55],.7,[0,9-s*11,0])
 ball(gold,C(s*24,-15,0),[4,4,4])
}
disc(gold,C(0,-30,5),14,3,[90,0,0])
disc(pine,C(0,-31.6,5),11.5,.5,[90,0,0])
box(shine,C(0,-32,5),[8,.9,5.7],.42,[0,9,0])
for(const s of [-1,1])arc(hide,[C(s*3.6,-32.5,7.3),C(0,-32.5,4.6)],.31)

light([-125,-155,245],145,145000,'#fff1db')
light([145,-110,145],130,63000,'#e1f3ff')
light([45,100,210],100,115000,'#ffce98')
await save([75,-435,155],[5,0,69],201,{backend:'metal'})
