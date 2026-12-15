-- Loaded after Contact, Balance, Carrier and SupportEvidence.
namespace SupportMotion
open Contact Balance

structure Pose where
  xyz : Vec
  w : Int

structure Rotor extends Pose where
  before : Pose
  after : Pose
  x : Vec
  y : Vec
  z : Vec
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

-- Fixed-point Horner evaluation of cos(x) and sinc(x), scaled by u.
-- z/u² is the squared half-angle. offset 0 uses (2k)! and 1 uses (2k+1)!.
def series (u z offset : Int) : Nat → Int → Int
  | 0, acc => acc
  | k+1, acc =>
    let n := 2 * (Int.ofNat k + 1) + offset
    series u z offset k (u - (z * acc) / (u*u*n*(n-1)))

-- Compare exp(dt*omega/2) with end * conjugate(start), modulo sign.
-- The angle cap prevents adding whole turns. The scalar guard excludes
-- ambiguous half turns. Both comparisons operate in world coordinates.
def arc (s dt : Int) (a b : Pose) (rate : Vec) : Bool :=
  let u := 2*s*s
  let v := mul dt rate
  let z := dot v v
  let w := a.w*b.w + dot a.xyz b.xyz
  let q := add (sub (mul a.w b.xyz) (mul b.w a.xyz)) (cross a.xyz b.xyz)
  let sign : Int := if w < 0 then -2 else 2
  let close := fun err : Int => decide (err.natAbs * 10^11 ≤ (u*u).natAbs)
  decide (s > 0 ∧ dt > 0) &&
    Carrier.unitRotation s a.xyz a.w && Carrier.unitRotation s b.xyz b.w &&
    decide (w.natAbs * 20000000 > (s*s).natAbs ∧ z*10^12 ≤ 2467401100273*u*u) &&
    close (u * (series u z 0 10 u - sign*w)) &&
    (let err := sub (mul (series u z 1 10 u) v) (mul (sign*u) q)
     close err.x && close err.y && close err.z)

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
    rotations.all (fun b => arc s l b.before b.toPose b.incoming &&
      arc s r b.toPose b.after b.outgoing) &&
    agrees spinUnit torque (mul (1000*s^8*(l+r)^2) intrinsic) &&
    agrees forceUnit net (mul (1000*s*d) ⟨w.shear.x,w.shear.y,w.normal⟩) &&
    agrees (forceUnit*s) (add moment (mul forceUnit intrinsic)) ⟨0,0,forceUnit*w.yaw⟩

end SupportMotion
