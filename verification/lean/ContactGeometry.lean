-- Inputs are exact binary observations encoded at scale s. A positive
-- overlap separates A from B by translating A along the reported normal.
namespace ContactGeometry
open Contact Balance

def abs (v : Int) : Int := v.natAbs

structure Pose where
  shape : Nat
  dims : Vec
  center : Vec
  xyz : Vec
  w : Int

def valid (s : Int) (p : Pose) : Bool :=
  decide (p.shape ≤ 2 ∧ p.dims.x > 0 ∧ p.dims.y > 0 ∧ p.dims.z > 0) &&
    Carrier.unitRotation s p.xyz p.w

def inverse (p : Pose) (v : Vec) := Carrier.rotate (mul (-1) p.xyz) p.w v

-- Local positions use denominator 2*s^4, unit directions s^3. The radius
-- and half lengths below therefore use the full dimensions times s^3.
def inside (p : Pose) (k tol : Int) (v : Vec) : Bool :=
  let x := k*p.dims.x
  let y := k*p.dims.y
  let z := k*p.dims.z
  if p.shape = 0 then
    decide (abs v.x ≤ x+tol ∧ abs v.y ≤ y+tol ∧ abs v.z ≤ z+tol)
  else if p.shape = 1 then decide (dot v v ≤ (max (max x y) z + tol)^2)
  else decide (v.x^2 + v.y^2 ≤ (max x y + tol)^2 ∧ abs v.z ≤ z+tol)

-- Check the support function independently of the solver's feature
-- selection. Squared bounds avoid rounded roots at cylinder rims.
def support (p : Pose) (k tol : Int) (v n : Vec) : Bool :=
  let d := dot v n
  let err := tol*k
  let r := k * max p.dims.x p.dims.y
  if p.shape = 0 then
    let h := k*(p.dims.x*abs n.x + p.dims.y*abs n.y + p.dims.z*abs n.z)
    decide (abs (h-d) ≤ err)
  else if p.shape = 1 then
    let residual := sub (mul k v) (mul (max r (k*p.dims.z)) n)
    decide (dot residual residual ≤ err^2)
  else
    let side := d - k*p.dims.z*abs n.z
    let rad := r^2*(n.x^2+n.y^2)
    decide (side+err ≥ 0 ∧ (max 0 (side-err))^2 ≤ rad ∧ rad ≤ (side+err)^2)

-- Pair contact conventions. A sphere supplies its surface point, a
-- box-cylinder pair uses the cylinder point, like solids use the midpoint.
def shift (a b : Pose) : Int :=
  if a.shape = 1 then 0 else if b.shape = 1 then -2
  else if a.shape = b.shape then -1 else if a.shape = 2 then 0 else -2

def surface (s : Int) (p : Pose) (witness point normal : Vec) (distance : Int) : Bool :=
  let k := s^3
  let tol := (2*s^4)/10000000
  let shared := inverse p (mul (2*s) (sub witness p.center))
  let offset := add (mul (2*s) (sub point p.center)) (mul distance normal)
  let v := inverse p offset
  inside p k ((2*s^4)/50000000) shared &&
    inside p k tol v && support p k tol v (inverse p normal)

def accepts (s : Int) (a b : Pose) (witness point n : Vec) (depth : Int) : Bool :=
  let t := shift a b
  decide (s > 0 ∧ depth*50000000 ≥ -s ∧ abs (dot n n - s*s)*10^12 ≤ s*s) &&
    valid s a && valid s b &&
    surface s a witness point (mul (-1) n) (-t*depth) &&
    surface s b witness point n ((t+2)*depth)

-- The solver uses the surface radius for standalone sphere torque, even
-- when the contact point was chosen on the opposing sphere.
def arm (s : Int) (p : Pose) (point outward observed : Vec) (sphere : Bool) : Bool :=
  let expected := if sphere then mul (max p.dims.x (max p.dims.y p.dims.z)) outward
    else mul (2*s) (sub point p.center)
  let residual := sub expected (mul (2*s) observed)
  decide (dot residual residual * 10^16 ≤ (2*s*s)^2)

-- A scaled copy of a sweep has the same entry fraction and normal.
-- Tie the recorded path and combined radius to the two contact poses.
def sweep (s : Int) (a b : Pose) (p v curve : Vec) (radius t : Int) : Bool :=
  let diameter := fun q : Pose => max q.dims.x (max q.dims.y q.dims.z)
  let path := add (mul (s*s) p) (add (mul (s*t) v) (mul (t*t) curve))
  let residual := sub path (mul (s*s) (sub a.center b.center))
  decide (a.shape = 1 ∧ b.shape = 1 ∧ radius > 0 ∧
    abs (diameter a + diameter b - 2*radius)*10^12 ≤ radius ∧
    dot residual residual * 10^16 ≤ (s*s*(s+radius))^2)

-- Two support bounds enclose directional penetration. The same proof
-- works with signed gaps and does not assume a unit-length normal.
theorem directionalSeparation (n a b p q : Vec) (depth slack : Int)
    (lower : dot n a ≥ dot n p - slack)
    (upper : dot n b ≤ dot n q + slack)
    (gap : sub q p = mul depth n) :
    dot n (sub b a) ≤ depth * dot n n + 2 * slack := by
  have projected : dot n q - dot n p = depth * dot n n := by
    have h := congrArg (dot n) gap
    unfold sub add mul dot at *
    simp only at *
    grind
  have linear : dot n (sub b a) = dot n b - dot n a := by
    unfold sub add mul dot
    simp only
    grind
  omega

end ContactGeometry
