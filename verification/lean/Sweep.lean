import Std
namespace Sweep
def gap (a b c t : Rat) := a*t*t + 2*b*t + c
theorem earlier (a b c lo t : Rat) (ha : 0 ≤ a) (hs : a*lo + b ≤ 0)
    (h : 0 < gap a b c lo) (ht : t ≤ lo) : 0 < gap a b c t := by
  have diff : gap a b c t = gap a b c lo + (lo-t)*(a*(lo-t) - 2*(a*lo+b)) := by
    unfold gap
    grind
  have delta : 0 ≤ lo-t := by grind
  have prod := Rat.mul_nonneg ha delta
  have factor : 0 ≤ a*(lo-t) - 2*(a*lo+b) := by grind
  have incr := Rat.mul_nonneg delta factor
  rw [diff]
  grind

end Sweep

namespace Sweep

-- The separation coefficients are built here from the input vectors.
structure Vec where
  x : Rat
  y : Rat
  z : Rat

def dot (p q : Vec) := p.x*q.x + p.y*q.y + p.z*q.z

theorem separation (p v : Vec) (r t : Rat) :
    gap (dot v v) (dot p v) (dot p p - r*r) t =
    (p.x+t*v.x)^2 + (p.y+t*v.y)^2 + (p.z+t*v.z)^2 - r^2 := by
  unfold gap dot
  grind

def accepts (p v : Vec) (r lo hi : Rat) : Bool :=
  let a := dot v v
  let b := dot p v
  let c := dot p p - r*r
  decide (0 < r ∧ 0 ≤ lo ∧ lo < hi ∧ hi ≤ 1 ∧ hi-lo ≤ 1/10000000 ∧
    0 ≤ a ∧ a*lo+b ≤ 0 ∧ 0 < gap a b c lo ∧ gap a b c hi ≤ 0)

theorem certified (p v : Vec) (r lo hi : Rat) (ok : accepts p v r lo hi = true) :
    let g := gap (dot v v) (dot p v) (dot p p - r*r)
    (∀ t : Rat, t ≤ lo → 0 < g t) ∧ g hi ≤ 0 ∧ hi-lo ≤ 1/10000000 := by
  simp only [accepts, decide_eq_true_eq] at ok
  obtain ⟨_, _, _, _, width, ha, hs, before, after⟩ := ok
  exact ⟨fun t ht => earlier _ _ _ _ t ha hs before ht, after, width⟩

-- A bracket around the exit has a receding lower endpoint.
example : accepts ⟨-2,0,0⟩ ⟨4,0,0⟩ 1 (3/4) (3/4+1/100000000) = false := by decide +kernel

end Sweep
