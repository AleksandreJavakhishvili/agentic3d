-- Coordinates are (normal, tangent, bitangent). All three vectors
-- are in mm/s and scaled by s, including impulse per unit node mass.
namespace ImpactLaw
open Contact

structure Reading where
  s : Int
  tol : Int
  mu : Int
  initial : Vec
  final : Vec
  push : Vec

-- The requested speed tolerance is recorded in the observation packet.
def normalClosure (r : Reading) : Bool :=
  decide (0 < r.s ∧ r.initial.x < 0 ∧ 0 < r.push.x ∧
    -r.tol ≤ r.final.x ∧ r.final.x ≤ r.tol)

-- Nonnegative load, Coulomb disk and maximum dissipation at final
-- slip. Squaring is sound only after checking the sign of the bound.
def coulomb (r : Reading) : Bool :=
  let j := r.push
  let v := r.final
  let cap := r.mu*j.x
  let tol := r.s*r.s/10000
  let bound := r.s*(tol-(j.y*v.y+j.z*v.z))
  let limit := cap+r.s*r.s/1000000000
  let slip := v.y*v.y+v.z*v.z
  decide (0 < r.s ∧ 0 ≤ r.mu ∧ 0 < j.x ∧
    r.s*r.s*(j.y*j.y+j.z*j.z) ≤ limit*limit ∧
    (slip ≤ r.tol*r.tol ∨ (0 ≤ bound ∧ cap*cap*slip ≤ bound*bound)))

-- Twice the local work per unit mass is J dot (v_before + v_after).
def passivity (r : Reading) : Bool :=
  decide (0 < r.s ∧ (dot r.push r.initial + dot r.push r.final)*10000 ≤ r.s*r.s)

end ImpactLaw
