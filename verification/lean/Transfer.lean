-- A spring step changes momentum before gravity, contacts or pose integration.
-- Geometry and signed solver impulses are shared by both endpoints.
namespace Transfer
open Contact Balance Mechanical

structure Link where
  a : Anchor
  b : Anchor
  point : Bool
  separation : Vec
  impulse : Vec

structure Result where
  valid : Bool
  push : Vec
  moment : Vec

-- Center-relative arm and push have denominator s³, moment has s⁶.
-- For axial links the observed distance must enclose the geometric
-- distance within 1e-10 mm plus a relative 1e-12 allowance.
def contribution (s : Int) (l : Link) (first : Bool) : Result :=
  let a := worldPoint s l.a
  let b := worldPoint s l.b
  let d := sub b a
  let arm := if first then sub a (mul (s*s) l.a.center) else sub b (mul (s*s) l.b.center)
  let dist := l.separation.x * s*s
  let tol := (100*s^3 + dist)/1000000000000
  let valid := if l.point then decide (sq (sub d (mul (s*s) l.separation)) ≤ (s^3/10000000000)^2)
    else decide (dist ≥ 0 ∧ (max 0 (dist-tol))^2 ≤ sq d ∧ sq d ≤ (dist+tol)^2 ∧
      (dist = 0 → l.impulse.x = 0))
  let f := fun x => x*l.impulse.x / l.separation.x
  let push : Vec := if l.point then mul (s*s) l.impulse else ⟨f d.x, f d.y, f d.z⟩
  let signed := if first then push else mul (-1) push
  ⟨valid && unitAnchor s l.a && unitAnchor s l.b, signed, cross arm signed⟩

def size (v : Vec) := v.x.natAbs + v.y.natAbs + v.z.natAbs

-- Allow for rounding of the backend state even when the net impulse
-- is small relative to the initial momentum or the opposing impulses.
def close (single : Bool) (scale : Int) (a b j : Vec) (work : Nat) : Bool :=
  let total := size a + size b + work
  let tol := if single then (scale.natAbs + 2*total)/1000000
    else (10000*scale.natAbs + total)/1000000000000
  decide ((sq (sub (sub b a) j)).natAbs ≤ tol^2)

def still : Carrier.Motion :=
  let zero : Vec := ⟨0,0,0⟩
  ⟨zero,zero,zero,0⟩

-- The predicted anchor speed includes rotation about the mass center.
-- Velocities have denominator s^4 before projection onto the link.
def speed (s : Int) (p : Anchor) (m : Carrier.Motion) : Vec :=
  let arm := sub (worldPoint s p) (mul (s*s) p.center)
  add (mul (s^3) m.velocity) (cross m.spin arm)

def closing (s cutoff rest : Int) (cable : Bool) (l : Link)
    (u : Vec) (a b : Carrier.Motion) : Bool :=
  let va := speed s l.a a
  let vb := speed s l.b b
  let v := sub va vb
  let limit := (10000*(s^4).natAbs + size va + size vb)/1000000000000
  if l.point then decide ((sq (sub v (mul (s^3) u))).natAbs ≤ limit^2)
  else if l.separation.x < cutoff ∨ (cable ∧ l.separation.x < rest) then decide (u.x = 0)
  else
    let d := sub (worldPoint s l.b) (worldPoint s l.a)
    let length := l.separation.x*s*s
    decide ((dot d v - length*s^3*u.x).natAbs ≤ length.natAbs * limit)

structure Sum where
  ok : Bool
  p : Vec
  l : Vec
  linear : Nat
  angular : Nat

def accepts (s mass : Int) (single : Bool) (shape : Nat) (dims : Vec) (assembly : Option Assembly)
    (a b predicted : Carrier.Motion) (dt : Int) (gravity force torque : Vec) (links : List Result) : Bool :=
  let zero : Vec := ⟨0,0,0⟩
  let total := links.foldl (fun (t : Sum) j =>
    ⟨t.ok && j.valid, add t.p j.push, add t.l j.moment,
      t.linear + size j.push, t.angular + size j.moment⟩) ⟨true, zero, zero, 0, 0⟩
  let rot := Mechanical.angular s shape dims mass assembly
  let k := 240*s*s
  -- The spring solve predicts half a step of the external velocity
  -- increment. The actual backend receives those loads later.
  let drift := mul dt (add (mul mass gravity) (mul (1000*s) force))
  let twist := mul (120000*s^6*dt) torque
  let estimate := add (mul 2 total.p) drift
  let rotation := add (mul k total.l) twist
  total.ok && Carrier.unit s a && Carrier.unit s b &&
    decide (sq (sub a.xyz b.xyz) = 0 ∧ a.w = b.w) &&
    decide (sq (sub a.xyz predicted.xyz) = 0 ∧ a.w = predicted.w) &&
    close false (2*s^3) (mul (2*mass*s) a.velocity) (mul (2*mass*s) predicted.velocity)
      estimate (2*total.linear + size drift) &&
    close false (240*s^8) (rot a) (rot predicted) rotation
      (k.natAbs * total.angular + size twist) &&
    close single (s^3) (mul (mass*s) a.velocity) (mul (mass*s) b.velocity) total.p total.linear &&
    close single (240*s^8) (rot a) (rot b) (mul k total.l) (k.natAbs * total.angular)

end Transfer
