-- Include after JointGeometry. Hinge stops include zero and lie in [-π, π].
namespace Joint
open Contact Balance

-- A projected half turn has a unique +π representative. Otherwise pick
-- the hemisphere w > 0. Negating the whole quaternion preserves the sign.
-- Compare the half-angle ray against the stop on the same side of zero.
-- cross / along is tan(excess/2) outside that stop. Inside the interval
-- the twist contribution is zero. Combine its square with swing.
def hingeBound (s bound coordinate low high : Int) (a b : Mount) : Bool :=
  let qa := compose a.pose a.frame
  let qb := compose b.pose b.frame
  let q := compose ⟨mul (-1) qa.xyz, qa.w⟩ qb
  let negative := decide (q.xyz.x*q.w < 0)
  let stop := if negative then -low else high
  let x := (q.xyz.x.natAbs : Int)
  let w := (q.w.natAbs : Int)
  let den := x*x + w*w
  let swing := q.xyz.y*q.xyz.y + q.xyz.z*q.xyz.z
  let half := stop / 2
  -- The scene format uses binary64 Math.PI for the inclusive endpoint.
  let piScaled := 884279719003555*s
  let full := stop * 281474976710656 == piScaled
  let c := if full then 0 else series s half 0
  let sn := if full then s else half * series s half 1 / s
  let excess := max 0 (x*c - w*sn)
  let along := w*c + x*sn
  let remaining := bound*bound*den - 4*s*s*swing
  -- The geometry check admits either quaternion sign. Reject the opposite
  -- coordinate branch near the wrap even if both stops allow the pose.
  decide (s ≥ 2^64 ∧ bound ≥ 0 ∧ low ≤ 0 ∧ high ≥ 0 ∧ low < high ∧
    max (-low) high * 281474976710656 ≤ piScaled ∧
    (x ≤ w ∨ (coordinate < 0 ↔ negative = true)) ∧
    den > 0 ∧ remaining ≥ 0 ∧
    (excess = 0 ∨ (along > 0 ∧ 4*s*s*den*excess*excess ≤ remaining*along*along)))

theorem hingeRayNorm (x w c sn : Int) :
    (x*c - w*sn)^2 + (w*c + x*sn)^2 = (x^2 + w^2)*(c^2 + sn^2) := by
  grind
end Joint
