import Std

namespace Contact

-- Every measured scalar is an exact integer multiple of 1/s.
structure Vec where
  x : Int
  y : Int
  z : Int

def dot (a b : Vec) := a.x*b.x + a.y*b.y + a.z*b.z

-- Tangent vectors have denominator s^3 after removing the normal part.
def tangent (s : Int) (a n : Vec) : Vec :=
  let d := dot a n
  ⟨s*s*a.x-d*n.x, s*s*a.y-d*n.y, s*s*a.z-d*n.z⟩

def accepts (s mu restitution threshold : Int) (n before after impulse : Vec) : Bool :=
  let square := s*s
  let cube := square*s
  let tol := cube/100000000
  let incident := dot before n
  let target := if incident < -threshold*s then -restitution*incident else 0
  let speed := s*dot after n
  let load := dot impulse n
  let cap := mu * max 0 load
  let j := tangent s impulse n
  let slip := tangent s after n
  -- Compare cap * |slip| to a nonnegative bound before squaring.
  let bound := tol * max cube cap - dot slip j
  decide (s > 0 ∧ mu ≥ 0 ∧ 0 ≤ restitution ∧ restitution ≤ s ∧ threshold ≥ 0) &&
  decide ((square - dot n n).natAbs * 1000000000000 ≤ square.natAbs) &&
  decide (s*load ≥ -tol ∧ dot j j ≤ (cap+tol)*(cap+tol)) &&
  decide (bound ≥ 0 ∧ cap*cap*dot slip slip ≤ bound*bound) &&
  decide (target-speed ≤ tol ∧ (100000000000*load ≤ square ∨ speed-target ≤ tol))

end Contact
