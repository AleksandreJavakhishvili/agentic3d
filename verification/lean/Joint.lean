-- Include after Contact, Balance, Carrier, Inertia, Mechanical and Motor.
namespace Joint
open Contact Balance

-- The linear impulse and the pure angular impulse act on the second
-- endpoint. The first receives their negatives at its own lever arm.
structure Reaction where
  kind : Nat
  armA : Vec
  armB : Vec
  axis : Vec
  linear : Vec
  couple : Vec
  drive : Int
  stop : Int
  effort : Int
  limited : Bool

def accepts (s time : Int) (r : Reaction) : Bool :=
  let axial := if r.kind = 2 then r.couple else r.linear
  let diff := dot axial r.axis - s*(r.drive + r.stop)
  decide (0 < s ∧ 0 < time ∧ r.kind ≤ 3 ∧ 0 ≤ r.effort ∧
    (r.limited = true ∨ r.stop = 0)) &&
  Motor.bounded s time r.effort r.drive &&
  (if r.kind < 2 then
    decide (r.effort = 0 ∧ r.stop = 0 ∧ r.limited = false) &&
    (r.kind == 0 || near s r.couple)
  else
    decide ((dot r.axis r.axis - s*s).natAbs * 10^12 ≤ s*s ∧
      diff.natAbs * 10^8 ≤ s*s))

structure BodySample where
  mass : Int
  shape : Nat
  dims : Vec
  xyz : Vec
  w : Int
  assembly : Option Mechanical.Assembly
  v0 : Vec
  v1 : Vec
  spin0 : Vec
  spin1 : Vec
  contact : Vec
  moment : Vec

def balanced (s : Int) (b : BodySample) (loads : List (Reaction × Bool)) : Bool :=
  let linear := loads.foldl (fun p (r, first) =>
    if first then sub p r.linear else add p r.linear) b.contact
  let angular := loads.foldl (fun l (r, first) =>
    let arm := if first then r.armA else r.armB
    let change := add (cross arm r.linear) (mul s r.couple)
    if first then sub l change else add l change) (mul s b.moment)
  let rotation := Mechanical.angular s b.shape b.dims b.mass b.assembly
    ⟨sub b.v1 b.v0, sub b.spin1 b.spin0, b.xyz, b.w⟩
  let valid := match b.assembly with
    | none => true
    | some a => Mechanical.validAssembly s (884279719003555*s / 281474976710656) b.mass a
  decide (s > 0 ∧ b.mass > 0 ∧ b.shape ≤ 2 ∧ b.dims.x > 0 ∧ b.dims.y > 0 ∧ b.dims.z > 0) &&
    valid && Carrier.unitRotation s b.xyz b.w &&
    Inertia.agrees (s*s) (mul b.mass (sub b.v1 b.v0)) (mul s linear) &&
    Inertia.agrees (240*s^8) rotation (mul (240*s^6) angular)

end Joint
