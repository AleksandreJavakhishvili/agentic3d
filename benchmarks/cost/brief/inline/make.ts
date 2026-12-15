import { compose } from '../../../../src/compose.js'

const { mat, add, box, tube, light, save } = compose('Nightwave')
const blue = mat('enamel','#102744',.22)
const brass = mat('brass','#e7b665',.26,'metal')
const bronze = mat('bronze','#976233',.32,'metal')
const ivory = mat('ivory','#ffebc5',.34)
const dark = mat('rubber','#12151b',.68)
const mesh = mat('mesh','#282326',.85)
const dial = mat('dial','#102022',.26)
const orange = mat('needle','#ff601b',.3)
const hide = mat('leather','#763722',.48)
const piping = mat('welt','#ad6036',.46)
const floor = mat('floor','#eeeae1',.78)

box(floor,[0,0,-2],[3000,3000,4],0)
for (const x of [-83,83]) for (const y of [-24,24])
  box(dark,[x,y,4],[27,18,8],3)
box(blue,[0,0,76],[224,86,138],15)

// Rolled trim and staggered perforations
box(bronze,[-40,-42,76],[122,8,115],4)
box(brass,[-40,-43,76],[121,8,114],4)
box(ivory,[-40,-44,76],[117,9,110],4.4)
const disc = (m:string,x:number,y:number,z:number,r:number,d:number) =>
  add('cylinder',m,[x,y,z],[2*r,2*r,d],[90,0,0])
for(let j=-12;j<=12;j++){
  const odd = Math.abs(j%2)
  for(let i=-11;i<=11-odd;i++){
    if(Math.abs(j)===12 && Math.abs(i)===11) continue
    disc(mesh,-40+(i+odd/2)*4.8,-48.5,76+j*4.13,1.43,.16)
  }
}

// Inset horizontal tuner
box(brass,[62,-43,105],[77,8,35],4)
box(dark,[62,-44,105],[74,7,32],3)
box(dial,[62,-46,105],[71,3.4,29],1.6)
box(brass,[62,-47.9,104],[64,.5,.55],.2)
for(let i=-15;i<=15;i++){
  const h = i%5===0 ? 8 : i%2===0 ? 5 : 3
  box(ivory,[62+i*2,-48,106+h/2],[.62,.5,h],.2)
  if(i%5===0) disc(brass,62+i*2,-48,99,1,.5)
}
box(orange,[71,-48.65,105],[1.55,1,26],.45)

for(const x of [42,82]){
  disc(dark,x,-43,56,18,4)
  disc(brass,x,-45,56,16.8,1.3)
  disc(bronze,x,-51,56,14,12)
  for(let i=0;i<44;i++){
    const a=i*Math.PI/22
    disc(brass,x+13.9*Math.cos(a),-51.5,56+13.9*Math.sin(a),.78,10.8)
  }
  disc(brass,x,-57,56,14,2)
  disc(bronze,x,-58,56,12,.6)
  disc(brass,x,-58.5,56,11.4,.8)
  box(dark,[x,-59,64],[1.2,.5,5],.24)
}

// Leather strap with a raised welt along each edge
for(const s of [-1,1]){
  box(bronze,[s*71,0,146],[23,24,4],1.8)
  box(brass,[s*71,0,151],[16,20,10],3)
  disc(bronze,s*71,-10,151,3,1)
  disc(brass,s*71,-10.7,151,2,.8)
}
for(let k=-3;k<=3;k++){
  const path:[number,number,number][]=[]
  for(let i=0;i<=48;i++){
    const t=Math.PI*i/48
    path.push([71*Math.cos(t),k*2.2,155+40*Math.sin(t)])
  }
  tube(Math.abs(k)===3?piping:hide,path,2.65)
}

light([-210,-260,385],290,720000,'#fff2df')
light([290,-150,220],230,320000,'#e3eeff')
light([55,185,335],200,580000,'#fff1db')
await save([285,-660,297],[0,0,94],303,{autoExposure:true,backend:'metal'})
