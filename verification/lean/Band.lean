import Std

namespace Band

-- At the beginning of pivot i the unprocessed suffix still has
-- lower width b. Previous pivots may have enlarged the right edge.
def inside (b i r c : Nat) : Prop :=
  r ≤ c + b ∧ (c ≤ r + b ∨ c < i + 2*b)

theorem initial (b r c : Nat) (lo : r ≤ c+b) (hi : c ≤ r+b) :
    inside b 0 r c := by
  exact ⟨lo, Or.inl hi⟩

-- A nonzero in column i can only occur in the search window. Every
-- live entry of any pivot candidate fits the doubled upper band.
theorem pivot (b i r c : Nat) (candidate : inside b i r i)
    (entry : inside b i r c) : r ≤ i+b ∧ c ≤ i+2*b := by
  unfold inside at *
  omega

-- A swap or elimination combines rows from the pivot window. For the
-- remaining columns their union of possible nonzeros fits the next band.
theorem fill (b i r c source : Nat) (live : i < c)
    (dest : r ≤ i+b) (src : source ≤ i+b)
    (entry : inside b i source c) : inside b (i+1) r c := by
  unfold inside at *
  omega

theorem untouched (b i r c : Nat) (entry : inside b i r c) :
    inside b (i+1) r c := by
  unfold inside at *
  omega

-- Offset in row i+d for column i+k, including the extreme fill slot.
theorem offset (b d k : Nat) (down : d ≤ b) (right : k ≤ 2*b) :
    b+k-d < 3*b+1 ∧ b+k-d+d = b+k := by omega

end Band
