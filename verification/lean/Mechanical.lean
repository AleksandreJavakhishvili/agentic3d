-- Independent reconstruction in kg mm²/s², with binary inputs scaled by s.
namespace Mechanical
open Contact Balance

structure Reading where
  rigid : Int
  fiber : Int
  spring : Int
  restoring : Int
  gravity : Int

structure Solid where
  mass : Int
  shape : Nat
  dims : Vec
  center : Vec
  motion : Carrier.Motion

structure Node where
  pos : Vec
  prev : Vec
  target : Vec

structure Layer where
  mass : Int
  frequency : Int
  nodes : List Node

def sq (v : Vec) := dot v v

-- Numerator over 480*s^9. Carrier.angular has denominator 240*s^8.
def kinetic (s : Int) (b : Solid) :=
  240*s^6*b.mass*sq b.motion.velocity +
    dot b.motion.spin (Carrier.angular b.shape b.dims b.mass b.motion)

-- Compare reported joules against num/den in kg mm²/s² within 1 fJ.
def agrees (s reported num den : Int) : Bool :=
  decide ((reported*1000000*den - num*s).natAbs * 1000000000 ≤ (den*s).natAbs)

-- Require the exact binary64 representation of π used by the integrator.
def accepts (s dt pi : Int) (g : Vec) (bodies : List Solid) (layers : List Layer)
    (r : Reading) : Bool :=
  let rigid := bodies.foldl (fun k b => k + kinetic s b) 0
  let travel := layers.foldl (fun k l => k + l.mass *
    l.nodes.foldl (fun a n => a + sq (sub n.pos n.prev)) 0) 0
  let stretch := layers.foldl (fun k l => k + l.mass*l.frequency^2 *
    l.nodes.foldl (fun a n => a + sq (sub n.pos n.target)) 0) 0
  let potential := bodies.foldl (fun u b => u - b.mass * dot g b.center) 0
  let gravity := layers.foldl (fun u l => u - l.mass *
    l.nodes.foldl (fun a n => a + dot g n.pos) 0) potential
  decide (s > 0 ∧ dt > 0 ∧ pi*281474976710656 = 884279719003555*s ∧ r.spring = 0) &&
  bodies.all (fun b => decide (b.mass > 0 ∧ b.shape ≤ 2 ∧ b.dims.x > 0 ∧
    b.dims.y > 0 ∧ b.dims.z > 0) && Carrier.unit s b.motion) &&
  layers.all (fun l => decide (l.mass > 0 ∧ l.frequency ≥ 0)) &&
  agrees s r.rigid rigid (480*s^9) &&
  agrees s r.fiber travel (2*s*dt^2) &&
  agrees s r.restoring (2*pi^2*stretch) (s^7) &&
  agrees s r.gravity gravity (s^3)

end Mechanical
