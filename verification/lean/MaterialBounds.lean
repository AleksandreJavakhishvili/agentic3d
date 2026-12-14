-- Load after Material. The denominator is positive and the represented
-- restitution is in [0,1] after dividing by the common scale.
namespace Material

def bounded (s : Int) (q : Int × Int) : Prop :=
  0 < q.2 ∧ 0 ≤ q.1 ∧ q.1 ≤ s * q.2

private theorem interpolateBounded (s speed : Int) (left : Int × Int)
    (rest : List (Int × Int)) (past : s * left.1 < speed)
    (hl : 0 ≤ left.2 ∧ left.2 ≤ s)
    (hr : ∀ k ∈ rest, 0 ≤ k.2 ∧ k.2 ≤ s) :
    bounded s (interpolate s speed left rest) := by
  induction rest generalizing left with
  | nil => simpa [interpolate, bounded] using hl
  | cons right tail ih =>
    have h := hr right (by simp)
    rw [interpolate]
    split
    · rename_i upper
      have u := Int.sub_nonneg.mpr upper
      have v := Int.sub_nonneg.mpr (Int.le_of_lt past)
      unfold bounded
      simp only [Int.mul_sub]
      refine ⟨by omega, Int.add_nonneg (Int.mul_nonneg u hl.1) (Int.mul_nonneg v h.1), ?_⟩
      apply Int.le_trans (Int.add_le_add (Int.mul_le_mul_of_nonneg_left hl.2 u)
        (Int.mul_le_mul_of_nonneg_left h.2 v))
      grind
    · exact ih right (by omega) h (fun k hk => hr k (by simp [hk]))

theorem evaluateBounded (s speed : Int) (p : Properties) (ok : valid s p = true) :
    bounded s (evaluate s speed p) := by
  simp only [valid, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true] at ok
  unfold evaluate
  cases eq : p.curve with
  | nil => simpa [bounded] using ok.1.1.2
  | cons first rest =>
    simp only
    have knots := ok.1.2
    rw [eq] at knots
    have h := (knots first (by simp)).2
    split
    · simpa [bounded] using h
    · exact interpolateBounded s speed first rest (by omega) h
        (fun k hk => (knots k (by simp [hk])).2)

theorem pairBounded (s speed : Int) (a b : Properties)
    (ha : valid s a = true) (hb : valid s b = true) :
    bounded s (pair s speed a b) := by
  obtain ⟨dx, nx, hx⟩ := evaluateBounded s speed a ha
  obtain ⟨dy, ny, hy⟩ := evaluateBounded s speed b hb
  unfold pair bounded
  simp only
  refine ⟨Int.mul_pos (by decide) (Int.mul_pos dx dy), ?_, ?_⟩
  · exact Int.add_nonneg (Int.mul_nonneg nx (Int.le_of_lt dy))
      (Int.mul_nonneg ny (Int.le_of_lt dx))
  · apply Int.le_trans (Int.add_le_add (Int.mul_le_mul_of_nonneg_right hx (Int.le_of_lt dy))
      (Int.mul_le_mul_of_nonneg_right hy (Int.le_of_lt dx)))
    grind

theorem pairSymmetric (s speed : Int) (a b : Properties) :
    pair s speed a b = pair s speed b a := by
  unfold pair
  simp only [Int.add_comm, Int.mul_comm]

-- A passing contact with appreciable load must separate at no more
-- than its incident closing speed plus the checker tolerance. This
-- also covers zero restitution and the low-speed threshold branch.
theorem reboundBounded (r : RigidReading) (ok : r.accepts = true)
    (loaded : r.s*r.s < 100000000000 * Contact.dot r.push r.normal) :
    let speed := r.s * Contact.dot r.final r.normal
    let tol := r.s*r.s*r.s / 100000000
    (-tol) ≤ speed ∧ speed ≤ r.s * max 0 (-(Contact.dot r.initial r.normal)) + tol := by
  simp only [RigidReading.accepts, Contact.accepts, Bool.and_eq_true, decide_eq_true_eq] at ok
  obtain ⟨⟨⟨⟨⟨hs, _, he, hle, ht⟩, _⟩, _⟩, _⟩, lo, hi⟩ := ok
  have hp := Int.le_of_lt hs
  have hm := Int.mul_nonneg ht hp
  simp only [Int.neg_mul] at lo hi
  dsimp only
  split at lo <;> simp_all only [↓reduceIte]
  · have hc : 0 ≤ -(Contact.dot r.initial r.normal) := by omega
    have hz := Int.mul_nonneg he hc
    have hb := Int.mul_le_mul_of_nonneg_right hle hc
    rw [Int.mul_neg] at hz
    rw [Int.mul_neg, Int.mul_neg] at hb
    rw [Int.max_eq_right hc, Int.mul_neg]
    omega
  · have := Int.mul_nonneg hp (show 0 ≤ max 0 (-(Contact.dot r.initial r.normal)) by omega)
    omega

end Material
