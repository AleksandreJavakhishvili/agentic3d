-- Include after JointPose. Compare distances to a finite slider segment
-- using the actual direction of the recorded mount, even if it is non-unit.
namespace Joint
open Contact Balance

-- For n > 0, x * sqrt(n) ≤ y iff x |x| n ≤ y |y|.
-- Preserve the sign on both sides when squaring.
private def scaledLE (x n y : Int) : Bool :=
  decide (x * (x.natAbs : Int) * n ≤ y * (y.natAbs : Int))

-- In units of s³, d is the anchor separation and p / sqrt(n) is its
-- projection onto the slider. Beyond either stop the nearest point is
-- that endpoint. Expand ‖d - stop * axis / sqrt(n)‖² ≤ radius².
def segmentBound (s bound low high : Int) (a b : Mount) : Bool :=
  let ra := Carrier.rotate a.pose.xyz a.pose.w a.offset
  let rb := Carrier.rotate b.pose.xyz b.pose.w b.offset
  let d := add (mul (s*s) (sub b.center a.center)) (sub rb ra)
  let q := compose a.pose a.frame
  let axis := Carrier.rotate q.xyz q.w ⟨1,0,0⟩
  let n := dot axis axis
  let p := dot d axis
  let lo := low*s*s
  let hi := high*s*s
  let radiusSq := bound*bound*s^4
  let endpoint := fun stop => scaledLE (dot d d + stop*stop - radiusSq) n (2*stop*p)
  decide (0 < s ∧ 0 ≤ bound ∧ low ≤ high ∧ 0 < n) &&
    if scaledLE (-lo) n (-p) then endpoint lo
    else if scaledLE hi n p then endpoint hi
    else decide ((dot d d - radiusSq)*n ≤ p*p)

-- At any rational parameter t/k on the unnormalized axis, the distance
-- test decomposes into the interior predicate plus a nonnegative square.
theorem sliderProjection (d axis : Vec) (t k radiusSq : Int) :
    let n := dot axis axis
    let p := dot d axis
    let delta := sub (mul k d) (mul t axis)
    n * (dot delta delta - radiusSq*k*k) =
      k*k*((dot d d - radiusSq)*n - p*p) + (t*n - k*p)^2 := by
  simp only [dot, sub, add, mul]
  grind

-- For an endpoint at signed distance stop, let m be the axis length.
-- The left side is the distance test cleared of its common denominator.
theorem sliderEndpoint (d axis : Vec) (stop m radiusSq : Int) (norm : dot axis axis = m*m) :
    let delta := sub (mul m d) (mul stop axis)
    dot delta delta - radiusSq*m*m =
      m * ((dot d d + stop*stop - radiusSq)*m - 2*stop*dot d axis) := by
  simp only [dot, sub, add, mul] at *
  grind

end Joint
