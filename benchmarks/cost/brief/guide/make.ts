import { compose } from '../../../../src/compose.js'

const { mat, box, add, tube, light, save } = compose('Nocturne')
mat('blue', '#10274a', .24)
mat('brass', '#edb966', .24, 'metal')
mat('satin', '#f6ce89', .37, 'metal')
mat('cream', '#ffebc1', .43)
mat('rubber', '#18191e', .72)
mat('dial', '#0b1b24', .32)
mat('orange', '#ff5916', .29)
mat('hide', '#793b24', .5)
mat('paper', '#eee9df', .87)

box('paper', [0,0,-.1], [150,150,.2], 0)
for (const s of [-1,1]) {
  for (const y of [-.59,.59])
    box('rubber', [2.29*s,y,.14], [.61,.47,.28], .09)
  const x = 1.86*s
  box('brass', [x,0,3.75], [.53,.58,.12], .055)
  box('brass', [x,0,3.91], [.31,.39,.32], .08)
}
box('blue', [0,0,1.97], [6,1.94,3.5], .39)

// A gently bowed grip with quarter-circle returns into the ferrules.
const grip: [number,number,number][] = []
for (let i=0; i<=64; i++) {
  const a = Math.PI*i/64
  grip.push([-1.86*Math.cos(a),0,4+.99*Math.sin(a)**.68])
}
tube('hide', grip, .128)

function disc(m:string, x:number, z:number, depth:number, r:number, h:number) {
  add('cylinder', m, [x,-depth,z], [2*r,2*r,h], [90,0,0])
}

// Punched sheet effect with staggered dark openings.
const cx = -1.31
disc('rubber',cx,1.97,.97,1.49,.12)
disc('brass',cx,1.97,1.037,1.455,.078)
disc('dial',cx,1.97,1.076,1.399,.023)
disc('cream',cx,1.97,1.089,1.373,.039)
for (let j=-11; j<=11; j++) {
  for (let i=-10; i<=10; i++) {
    const x = (i+j%2*.5)*.132, z = j*.1143
    if (Math.hypot(x,z)<1.267)
      disc('rubber',cx+x,1.97+z,1.108,.042,.004)
  }
}

const mid = 1.43
box('brass',[mid,-.99,2.65],[2.36,.17,.89],.082)
box('dial',[mid,-1.068,2.65],[2.21,.045,.74],.022)
for (const s of [-1,1]) {
  box('brass',[mid,-1.096,2.65+s*.387],[2.25,.087,.063],.03)
  box('brass',[mid+s*1.126,-1.096,2.65],[.063,.087,.79],.03)
}
box('satin',[mid,-1.093,2.61],[2,.008,.014],0)
for (let i=-15; i<=15; i++) {
  const x = mid+i*.065, h = i%5 ? .092 : .199
  box('cream',[x,-1.094,2.65+h/2],[.016,.01,h],0)
  if (!(i%3)) disc('satin',x,2.49,1.095,.023,.01)
}
box('orange',[1.71,-1.112,2.65],[.038,.026,.68],.01)

for (const x of [.83,2.03]) {
  disc('rubber',x,1.39,.983,.507,.117)
  disc('brass',x,1.39,1.046,.481,.046)
  disc('dial',x,1.39,1.084,.434,.052)
  disc('brass',x,1.39,1.23,.396,.32)
  for (let i=0; i<44; i++) {
    const a = i*Math.PI/22
    disc('satin',x+.395*Math.sin(a),1.39+.395*Math.cos(a),1.23,.021,.3)
  }
  disc('satin',x,1.39,1.39,.356,.024)
  disc('dial',x,1.664,1.403,.033,.006)
}

light([-4,-5,8],5,850,'#fff1df')
light([5,-3,5],4,360,'#dfedff')
light([1,4,7],3,720)
await save([7,-18,7.6],[0,0,2.42],7.65,{autoExposure:true,backend:'metal'})
