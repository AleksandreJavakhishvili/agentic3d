-- Include after Balance. Velocity during free drift is v + t*a.
namespace Joint
open Contact Balance

def driftSpeed (s h limit : Int) (v a : Vec) : Bool :=
  let finish := add (mul s v) (mul h a)
  decide (0 < s ∧ 0 < h ∧ 0 ≤ limit ∧ dot v v ≤ limit*limit ∧
    dot finish finish ≤ (s*limit)^2)

def driftSpin (limit : Int) (spin : Vec) : Bool :=
  decide (0 ≤ limit ∧ dot spin spin ≤ limit*limit)

-- Squared norm of an affine combination, cleared of the denominator.
theorem speedBlend (a b : Vec) (n k : Int) :
    let v := add (mul (n-k) a) (mul k b)
    dot v v + k*(n-k)*dot (sub b a) (sub b a) =
      n*((n-k)*dot a a + k*dot b b) := by
  simp only [sub, add, mul, dot]
  grind

-- Every rational fraction k/n of the interval obeys the same speed cap.
theorem speedThroughout (a b : Vec) (bound n k : Int)
    (left : dot a a ≤ bound) (right : dot b b ≤ bound)
    (lo : 0 ≤ k) (hi : k ≤ n) :
    let v := add (mul (n-k) a) (mul k b)
    dot v v ≤ n*n*bound := by
  have pos : 0 ≤ n-k := by omega
  have h := Int.add_le_add (Int.mul_le_mul_of_nonneg_left left pos)
    (Int.mul_le_mul_of_nonneg_left right lo)
  rw [show (n-k)*bound+k*bound = n*bound by grind] at h
  have h' := Int.mul_le_mul_of_nonneg_left h (Int.le_trans lo hi)
  rw [← Int.mul_assoc] at h'
  have square (x : Int) : 0 ≤ x*x := by
    rcases Int.le_total 0 x with hx | hx
    · exact Int.mul_nonneg hx hx
    · exact Int.mul_nonneg_of_nonpos_of_nonpos hx hx
  have sq : 0 ≤ dot (sub b a) (sub b a) := by
    let d := sub b a
    exact Int.add_nonneg (Int.add_nonneg (square d.x)
      (square d.y)) (square d.z)
  have step := Int.mul_nonneg (Int.mul_nonneg lo pos) sq
  rw [← speedBlend] at h'
  exact Int.le_trans (Int.le_add_of_nonneg_right step) h'
end Joint
