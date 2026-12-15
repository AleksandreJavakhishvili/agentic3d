import Std

namespace BoxGap

-- Coordinates of two interval centers and their nonnegative half widths.
structure Axis where
  a : Rat
  b : Rat
  h : Rat
  k : Rat

def valid (s : Axis) := 0 ≤ s.h ∧ 0 ≤ s.k
def inside (s : Axis) (x y : Rat) :=
  s.a-s.h ≤ x ∧ x ≤ s.a+s.h ∧ s.b-s.k ≤ y ∧ y ≤ s.b+s.k

def gap (s : Axis) :=
  (if s.a < s.b then s.b-s.a else s.a-s.b) - s.h - s.k

def dist (s : Axis) := if 0 < gap s then gap s else 0

theorem attained (s : Axis) (ok : valid s) :
    ∃ x y, inside s x y ∧ ((x-y) = dist s ∨ (y-x) = dist s) := by
  unfold valid at ok
  unfold inside dist gap
  by_cases left : s.a+s.h < s.b-s.k
  · exact ⟨s.a+s.h, s.b-s.k, by split <;> split <;> grind⟩
  by_cases right : s.b+s.k < s.a-s.h
  · exact ⟨s.a-s.h, s.b+s.k, by split <;> split <;> grind⟩
  by_cases h : s.a-s.h ≤ s.b-s.k
  · exact ⟨s.b-s.k, s.b-s.k, by split <;> split <;> grind⟩
  · exact ⟨s.a-s.h, s.a-s.h, by split <;> split <;> grind⟩

theorem interval (s : Axis) (ok : valid s) :
    gap s ≤ 0 ↔ ∃ x, inside s x x := by
  constructor
  · intro h
    obtain ⟨x,y,p,e⟩ := attained s ok
    have zero : dist s = 0 := by unfold dist; split <;> grind
    have : x = y := by grind
    exact ⟨x, by rw [this] at p ⊢; exact p⟩
  · rintro ⟨x,h⟩
    unfold inside at h
    unfold gap
    split <;> grind

def sq (x : Rat) := x*x

theorem lower (s : Axis) (x y : Rat) (p : inside s x y) :
    sq (dist s) ≤ sq (x-y) := by
  have h : dist s ≤ x-y ∨ dist s ≤ y-x := by
    unfold inside at p
    unfold dist gap
    split <;> split <;> grind
  have n : 0 ≤ dist s := by unfold dist; split <;> grind
  unfold sq
  rcases h with h | h
  · have := Rat.mul_nonneg (show 0 ≤ x-y-dist s by grind) (show 0 ≤ x-y+dist s by grind)
    grind
  · have := Rat.mul_nonneg (show 0 ≤ y-x-dist s by grind) (show 0 ≤ y-x+dist s by grind)
    grind

-- A squared radius budget admits a pair of points in the two cores
-- precisely when the signed squared residual is nonpositive.
theorem contact (u v w : Axis) (a : valid u) (b : valid v) (c : valid w) (r : Rat) :
    sq (dist u) + sq (dist v) + sq (dist w) - sq r ≤ 0 ↔
    ∃ x y z i j k, inside u x i ∧ inside v y j ∧ inside w z k ∧
      sq (x-i) + sq (y-j) + sq (z-k) ≤ sq r := by
  constructor
  · intro h
    obtain ⟨x,i,hx,dx⟩ := attained u a
    obtain ⟨y,j,hy,dy⟩ := attained v b
    obtain ⟨z,k,hz,dz⟩ := attained w c
    refine ⟨x,y,z,i,j,k,hx,hy,hz,?_⟩
    have eq (x y d : Rat) (e : x-y = d ∨ y-x = d) : sq (x-y) = sq d := by
      unfold sq
      grind
    rw [eq x i _ dx, eq y j _ dy, eq z k _ dz]
    grind
  · rintro ⟨x,y,z,i,j,k,hx,hy,hz,h⟩
    have := lower u x i hx
    have := lower v y j hy
    have := lower w z k hz
    grind

end BoxGap
