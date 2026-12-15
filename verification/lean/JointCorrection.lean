-- Include after JointMotion. Compare the solved pose against free drift.
namespace Joint
open Contact Balance

-- Clear the factor 1/2 and the common binary scale cubed.
def positionCorrection (s h bound : Int) (start : Placement)
    (finish velocity acceleration : Vec) : Bool :=
  let localCenter := Carrier.rotate start.rotation.xyz start.rotation.w start.center
  let delta := sub (mul (s*s) (sub finish start.origin)) localCenter
  let change := add (mul (2*s*h) velocity) (mul (h*h) acceleration)
  let residual := sub (mul 2 delta) change
  decide (0 < s ∧ 0 < h ∧ 0 ≤ bound ∧ dot residual residual ≤ (2*s*s*bound)^2)

-- Check the integer square root witness before using it. Reduce the
-- half-angle modulo π because q and -q represent the same rotation.
def rotationCorrection (s h bound root : Int) (a b : Rotation) (spin : Vec) : Bool :=
  let norm := dot spin spin
  let period := (884279719003555*s) / 281474976710656
  let half := (h*root / (2*s) + period/2) % period - period/2
  let sn := half * series s half 1 / s
  let c := series s half 0
  let predicted := if root = 0 then a else compose ⟨mul sn spin, root*c⟩ a
  decide (0 ≤ root ∧ root*root ≤ norm ∧ norm < (root+1)^2 ∧
    0 < h ∧ 0 < period ∧ (root = 0 ∨ sn ≠ 0 ∨ c ≠ 0)) &&
    turn s s bound predicted b
end Joint
