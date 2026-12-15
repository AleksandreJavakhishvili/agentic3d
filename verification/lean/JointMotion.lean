-- Include after JointSetup. Positions are centers of mass. For the first
-- placement only, apply the local center offset to the authored origin.
namespace Joint
open Contact Balance

def displacement (s h speed : Int) (start : Placement) (finish : Vec) : Bool :=
  let localCenter := Carrier.rotate start.rotation.xyz start.rotation.w start.center
  let delta := sub (mul (s*s) (sub finish start.origin)) localCenter
  decide (0 < s ∧ 0 < h ∧ 0 ≤ speed ∧ dot delta delta ≤ (s*h*speed)^2)

-- The unsigned half-angle ray is invariant under either quaternion sign.
-- Check the shortest turn using the same integer series as joint geometry.
def turn (s h rate : Int) (a b : Rotation) : Bool :=
  let q := compose ⟨mul (-1) a.xyz, a.w⟩ b
  let half := h*rate / (2*s)
  let c := series s half 0
  let sn := half * series s half 1 / s
  decide (s ≥ 2^64 ∧ 0 < h ∧ 0 ≤ rate) &&
    (if h*rate*281474976710656 ≥ 884279719003555*s*s then true
     else decide (dot q.xyz q.xyz * c*c ≤ q.w*q.w * sn*sn))
end Joint
