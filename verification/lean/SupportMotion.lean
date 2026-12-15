-- Loaded after Contact, Balance, Carrier and SupportEvidence.
namespace SupportMotion
open Contact Balance

structure Rotor where
  x : Vec
  y : Vec
  z : Vec
  xyz : Vec
  w : Int
  incoming : Vec
  outgoing : Vec

structure Load where
  mass : Int
  before : Vec
  center : Vec
  after : Vec
  rotor : Option Rotor

def tensor (r : Rotor) (v : Vec) : Vec :=
  add (mul v.x r.x) (add (mul v.y r.y) (mul v.z r.z))

-- Rotation with the same unit-length correction as the world pose sampler.
def rotate (s : Int) (q : Vec) (w : Int) (v : Vec) : Vec :=
  add (Carrier.rotate q w v) (mul (s*s-dot q q-w*w) v)

-- World torque in N mm over 1000*s^9*(l+r)^2. Time differences l,r
-- and measured world spin rates are scaled by s.
def spin (s l r : Int) (b : Rotor) : Vec :=
  let localVec := rotate s (mul (-1) b.xyz) b.w
  let omega := localVec (add (mul r b.incoming) (mul l b.outgoing))
  let alpha := localVec (mul 2 (sub b.outgoing b.incoming))
  let torque := add (mul (s^4*(l+r)) (tensor b alpha)) (cross omega (tensor b omega))
  rotate s b.xyz b.w torque

-- Absolute plus relative tolerance of 10^-8 per component.
def agrees (unit : Int) (actual expected : Vec) : Bool :=
  let ok := fun a b : Int => (a-b).natAbs*10^8 ≤ unit.natAbs + b.natAbs
  decide (ok actual.x expected.x ∧ ok actual.y expected.y ∧ ok actual.z expected.z)

-- Sum m(a-g) using a nonuniform second difference. Take moments
-- directly about the reported pressure center to check both horizontal
-- components without dividing by the vertical reaction.
def accepts (w : SupportEvidence.Demand) (t0 t1 t2 plane : Int)
    (gravity intrinsic : Vec) (loads : List Load) : Bool :=
  let s := w.s
  let l := t1-t0
  let r := t2-t1
  let d := l*r*(l+r)
  let forceUnit := 1000*s*s*d
  let spinUnit := 1000*s^9*(l+r)^2
  let zero : Vec := ⟨0,0,0⟩
  let pressure : Vec := ⟨w.center.x,w.center.y,plane⟩
  let force := fun b : Load =>
    let delta := sub (mul l (sub b.after b.center)) (mul r (sub b.center b.before))
    mul b.mass (sub (mul (2*s*s) delta) (mul d gravity))
  let net := loads.foldl (fun f b => add f (force b)) zero
  let moment := loads.foldl (fun m b => add m (cross (sub b.center pressure) (force b))) zero
  let rotations := loads.filterMap Load.rotor
  let torque := rotations.foldl (fun m b => add m (spin s l r b)) zero
  decide (s > 0 ∧ l > 0 ∧ r > 0 ∧ loads.length > 0 ∧ w.normal > 0) &&
    loads.all (fun b => decide (b.mass > 0)) &&
    rotations.all (fun b => Carrier.unitRotation s b.xyz b.w) &&
    agrees spinUnit torque (mul (1000*s^8*(l+r)^2) intrinsic) &&
    agrees forceUnit net (mul (1000*s*d) ⟨w.shear.x,w.shear.y,w.normal⟩) &&
    agrees (forceUnit*s) (add moment (mul forceUnit intrinsic)) ⟨0,0,forceUnit*w.yaw⟩

end SupportMotion
