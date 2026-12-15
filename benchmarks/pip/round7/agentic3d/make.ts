import { compose } from '../../../../src/compose.js'

const {mat, add, box, tube, bandedTube, skin, light, save} = compose('Pip')
type V = [number,number,number]
const fur = mat('cinnamon','#d54a19',.46)
const sun = mat('apricot','#f87927',.44)
const stripe = mat('chestnut','#963023',.46)
const milk = mat('vanilla','#fff0cd',.43)
const dark = mat('espresso','#39202a',.41)
const cocoa = mat('cocoa','#572932',.42)
const ear = mat('rosewood','#8e3f39',.48)
const ink = mat('ink','#170f19',.23)
const glass = mat('obsidian','#150e19',.105)
const glint = mat('spark','#ffffff',.16)
const sea = mat('lagoon','#06898b',.36)
const deep = mat('petrol','#06404c',.34)
const trim = mat('aqua','#3fc4b8',.33)
const hide = mat('leather','#884126',.37)
const edge = mat('saddle','#c77237',.37)
const gold = mat('brass','#ffb94b',.23,'metal')
const wax = mat('vermilion','#cb1a27',.28)
const paper = mat('ivory','#fff4d9',.5)
const fold = mat('crease','#d2955d',.48)
const stone = mat('travertine','#ffebd5',.56)
const peach = mat('peach','#f6af89',.68)
const ball = (m:string,p:V,d:V,r:V=[0,0,0])=>add('sphere',m,p,d,r)
const disc = (m:string,p:V,w:number,h:number)=>add('cylinder',m,p,[w,w,h])
const samples = (n:number,f:(t:number)=>V)=>Array.from({length:n+1},(_,i)=>f(i/n))
const {cos,sin,PI} = Math
function ring(m:string,p:V,a:number,b:number,r:number){
  const pts=samples(64,t=>[p[0]+a*cos(2*PI*t),p[1]+b*sin(2*PI*t),p[2]])
  pts[64]=pts[0]
  tube(m,pts,r)
}

// A broad cove swept up behind the turntable
box(peach,[0,-18,-.1],[60,40,.2],0)
const step=PI/96
for(let i=0;i<48;i++){
  const a=(i+.5)*step
  add('box',peach,[0,2+3.1*sin(a),3-3.1*cos(a)],[60,6.2*Math.tan(step/2)+.001,.2],[a*180/PI,0,0])
}
box(peach,[0,5.1,13],[60,.2,20],0)
disc(stone,[.36,0,.126],4.15,.248)
ring(stone,[.36,0,.19],2.071,2.071,.06)
ring(stone,[.36,0,.071],2.071,2.071,.06)
ring(gold,[.36,0,.125],2.115,2.115,.012)

// Bottlebrush, with the tip turning back towards the ear
const tail:V[]=[], bands:string[]=[], widths:number[]=[]
for(let i=0;i<=40;i++){
  const t=i/40, a=t*2.51
  tail.push([.21+2.13*sin(a*.82),.68+.21*sin(a),.83+1.43*(1-cos(a))])
  widths.push(.32+.28*sin(t*2.72)-.052*t**8)
  if(i) bands.push(i<=8?stripe:i<=13?sun:i<=18?stripe:i<=23?sun:i<=27?stripe:i<=31?sun:i<=35?stripe:sun)
}
bandedTube(bands,tail,widths)

// Stepping out
ball(dark,[-.44,-.04,.91],[.7,.76,1.06],[0,16,0])
ball(dark,[.44,.08,.88],[.68,.76,1.04],[0,-12,0])
ball(dark,[-.61,-.31,.532],[.82,1.08,.59],[9,0,-26])
ball(dark,[.52,-.11,.515],[.79,1,.556],[0,0,17])
for(const x of [-.84,-.64,-.44])
  ball(cocoa,[x,-.747+.36*(x+.7),.53],[.208,.19,.196])
ball(cocoa,[0,0,1.42],[1.65,1.36,1.48])
ball(fur,[-.045,0,1.93],[1.61,1.31,1.76],[0,-7,0])
ball(milk,[-.06,-.5,2],[1.11,.48,1.29])
ball(deep,[-.065,0,2.34],[1.57,1.5,.42])
ring(sea,[-.065,0,2.32],.716,.699,.078)

// Leather sling and gusseted mailbag
const sling:V[]=[[-.73,.05,2.43],[-.67,-.47,2.38],[-.45,-.68,2.23],
  [-.13,-.76,2.02],[.35,-.737,1.72],[.81,-.6,1.48],[1.21,-.27,1.4]]
for(const z of [-.052,0,.052])
  tube(hide,sling.map(([x,y,h]):V=>[x,y,h+z]),.068)
tube(edge,sling.map(([x,y,h]):V=>[x,y-.059,h+.064]),.014)
box(deep,[1.074,-.245,1.293],[.99,.56,.91],.17)
box(sea,[1.074,-.362,1.32],[.98,.43,.884],.139)
box(deep,[1.074,-.45,1.503],[1.013,.35,.526],.13)
box(sea,[1.074,-.47,1.546],[1.021,.37,.481],.132)
tube(trim,[[.684,-.609,1.417],[.77,-.647,1.386],[1.374,-.647,1.386],[1.46,-.609,1.417]],.014)
box(hide,[1.08,-.659,1.327],[.178,.07,.35],.034)
ball(gold,[1.08,-.711,1.298],[.148,.066,.148])
box(edge,[1.566,-.261,1.483],[.071,.178,.307],.033)
ball(gold,[1.605,-.261,1.454],[.066,.11,.11])

// Envelope in its own tilted plane
function letter(u:number,v:number,d=0):V{
  return [-.14+.985*u-.174*v,-.974-d,1.787+.174*u+.985*v]
}
add('box',paper,letter(0,0),[1.42,.092,.908],[0,-10,0])
for(const s of [-1,1]){
  tube(fold,[letter(s*.697,-.442,.046),letter(s*.157,-.009,.046)],.009)
  tube(fold,[letter(s*.7,.437,.046),letter(0,-.122,.046)],.017)
  tube(paper,[letter(s*.7,.452,.05),letter(0,-.103,.05)],.014)
}
ball(wax,letter(0,-.084,.071),[.318,.106,.303])
tube(wax,samples(32,t=>letter(.117*cos(2*PI*t),-.084+.117*sin(2*PI*t),.109)),.014)
for(const s of [-1,1])
  ball(gold,letter(.026*s,-.082,.128),[.073,.024,.123],[0,37*s,0])

skin(dark,[
  [[-.63,-.16,2.118,.291],[-.946,-.49,1.809,.312],[-.866,-.949,1.646,.248]],
  [[.54,-.185,2.091,.315],[.812,-.588,1.972,.287],[.57,-.968,1.843,.234]]
],.055,80)
for(const s of [-1,1]){
  ball(dark,letter(s*.684,-.073,.075),[.477,.395,.509],[0,26*s,0])
  for(let j=-1;j<=1;j++)
    ball(dark,letter(s*(.57+.033*j*j),-.071+j*.114,.186),[.221,.167,.175],[0,-10+12*s*j,0])
}

// Head cocked towards the raised paw
function H(x:number,y:number,z:number):V{
  return [-.15+.99452*x-.10453*z,y,3.474+.10453*x+.99452*z]
}
const oval=(m:string,x:number,y:number,z:number,a:number,b:number,c:number,tilt=0,yaw=0)=>
  ball(m,H(x,y,z),[a,b,c],[0,tilt-6,yaw])
function tuft(m:string,strokes:number[][][],smooth=.04){
  skin(m,strokes.map(path=>path.map(([x,y,z,r]):[number,number,number,number]=>[...H(x,y,z),r])),smooth,72)
}
for(const s of [-1,1]){
  tuft(milk,[[[s*.91,0,.75,.437],[s*1.298,.02,1.301,.159],[s*1.35,.015,.858,.23]]],.09)
  tuft(ear,[[[s*.977,-.236,.808,.264],[s*1.289,-.151,1.273,.092],[s*1.329,-.18,.876,.133]]],.045)
  oval(dark,s*1.146,-.393,.892,.412,.145,.463,23*s)
  oval(sun,s*1.176,-.474,.789,.295,.111,.221)
}
oval(fur,0,0,0,3.027,2.252,2.367)
oval(fur,0,-.013,-.278,3.14,2.14,1.682)

for(const s of [-1,1]){
  tuft(fur,[
    [[s*1.2,-.073,-.108,.347],[s*1.7,-.086,.033,.049]],
    [[s*1.16,-.055,-.41,.322],[s*1.65,-.081,-.446,.05]]
  ])
  tuft(milk,[
    [[s*.398,-.92,-.439,.242],[s*.897,-.766,-.422,.331],[s*1.32,-.555,-.275,.215],[s*1.702,-.319,-.149,.037]],
    [[s*.73,-.653,-.58,.323],[s*1.156,-.511,-.575,.247],[s*1.536,-.339,-.631,.044]],
    [[s*.818,-.837,-.297,.193],[s*.974,-.802,-.094,.104]]
  ],.078)
  oval(stripe,s*.632,-.933,-.042,.59,.268,.683,8*s,19*s)
  oval(glass,s*.622,-1.014,.003,.463,.306,.554,5*s,18*s)
  for(const [x,z,w] of [[-.052,.095,.108],[.067,.021,.044]]){
    const a=s*PI/10
    const y=-.156*Math.sqrt(1-(x/.2315)**2-(z/.277)**2)
    oval(glint,s*.622+x*cos(a)-y*sin(a),-1.014+x*sin(a)+y*cos(a),.003+z,w,w*.48,w,0,18*s)
  }
  oval(milk,s*.638,-.921,.46+(s==1?.054:0),.432,.206,.212,17*s,19*s)
  oval(sun,s*1.052,-1.012,-.392,.236,.05,.105,-11*s,26*s)
}

// Little smile, lifted at one corner
oval(milk,0,-1.023,-.435,1.182,.572,.785)
oval(dark,.016,-1.293,-.502,.375,.063,.186,-4)
oval(wax,.037,-1.326,-.543,.19,.025,.073)
for(const s of [-1,1]){
  oval(milk,s*.164,-1.18,-.357,.55,.306,.299)
  tube(ink,samples(14,t=>H(s*t*.279,-1.331+.018*t*t,-.408-.048*sin(t*PI)+t*t*(s===1?.059:.013))),.02)
}
oval(ink,0,-1.335,-.246,.353,.19,.209)
oval(ink,0,-1.342,-.293,.247,.166,.159)

// Peaked postal cap with a piped crown and winged brass button
oval(deep,-.07,0,.953,2.19,1.99,.536)
oval(deep,-.072,-.821,.875,2.146,1.395,.165)
oval(sea,-.072,-.822,.92,2.17,1.424,.153)
oval(sea,-.117,.011,1.258,2.566,2.235,.839,-3)
tube(gold,samples(40,t=>{
  const a=(t-.5)*2.9
  return H(-.07+1.068*sin(a),-.995*cos(a),1.004)
}),.029)
for(const s of [-1,1]){
  oval(gold,-.07+s*.993,-.398,.997,.111,.127,.124)
  for(let j=0;j<3;j++)
    oval(gold,-.07+s*(.291-.027*j),-1.074,1.335-.059*j,.294-.048*j,.069,.046,-12*s,14*s)
}
oval(gold,-.07,-1.12,1.285,.435,.105,.435)
oval(deep,-.07,-1.173,1.285,.341,.042,.341)
add('box',gold,H(-.07,-1.204,1.285),[.235,.046,.152],[0,-6,0])
tube(deep,[H(-.178,-1.231,1.348),H(-.07,-1.231,1.268),H(.038,-1.231,1.348)],.012)

light([-4.8,-5.4,8.6],4.6,1140,'#fff2e1')
light([5,-4,5.2],4,492,'#e3f6ff')
light([2.7,2.2,7.4],3,940,'#ffcc90')
await save([5.54,-21,6.82],[.36,0,2.54],6.62,{backend:'metal',autoExposure:true})
