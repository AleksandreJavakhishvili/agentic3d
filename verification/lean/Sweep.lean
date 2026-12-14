import Std

namespace Sweep

structure Vec where
  x : Rat
  y : Rat
  z : Rat

def dot (p q : Vec) := p.x*q.x + p.y*q.y + p.z*q.z
def path (p v a : Vec) (t : Rat) : Vec :=
  ⟨p.x+t*(v.x+t*a.x), p.y+t*(v.y+t*a.y), p.z+t*(v.z+t*a.z)⟩
def sub (p q : Vec) : Vec := ⟨p.x-q.x,p.y-q.y,p.z-q.z⟩

theorem square (x : Rat) : 0 ≤ x*x := by
  by_cases h : 0 ≤ x
  · exact Rat.mul_nonneg h h
  · have hn : 0 ≤ -x := by grind
    have := Rat.mul_nonneg hn hn
    grind

theorem norm (p : Vec) : 0 ≤ dot p p := by
  unfold dot
  have := square p.x
  have := square p.y
  have := square p.z
  grind

-- The plane normal to q at the lower bound separates the whole earlier
-- trajectory from the sphere if the affine factor is nonpositive at both ends.
theorem separation (p v a : Vec) (lo t : Rat) (ht : 0 ≤ t) (hle : t ≤ lo)
    (q : Vec) (hq : q = path p v a lo)
    (hs : dot q v + lo * dot q a ≤ 0)
    (he : dot q v + 2*lo * dot q a ≤ 0) :
    dot q q ≤ dot (path p v a t) (path p v a t) := by
  have factor : 0 ≤ -(dot q v + (lo+t)*dot q a) := by
    by_cases h : 0 ≤ dot q a
    · have delta : 0 ≤ lo-t := by grind
      have := Rat.mul_nonneg delta h
      grind
    · have neg : 0 ≤ -dot q a := by grind
      have := Rat.mul_nonneg ht neg
      grind
  have projection : dot q (sub (path p v a t) q) =
      (lo-t)*(-(dot q v + (lo+t)*dot q a)) := by
    rw [hq]
    unfold path dot sub
    grind
  have delta : 0 ≤ lo-t := by grind
  have pos := Rat.mul_nonneg delta factor
  rw [← projection] at pos
  have expand (x : Vec) : dot x x = dot q q + 2*dot q (sub x q) + dot (sub x q) (sub x q) := by
    unfold dot sub
    grind
  have := norm (sub (path p v a t) q)
  rw [expand (path p v a t)]
  grind

def accepts (p v a : Vec) (r lo hi : Rat) : Bool :=
  let q := path p v a lo
  let e := path p v a hi
  decide (0 < r ∧ 0 ≤ lo ∧ lo < hi ∧ hi ≤ 1 ∧ hi-lo ≤ 1/10000000 ∧
    dot q v + lo * dot q a ≤ 0 ∧ dot q v + 2*lo * dot q a ≤ 0 ∧
    r*r < dot q q ∧ dot e e ≤ r*r)

theorem certified (p v a : Vec) (r lo hi : Rat) (ok : accepts p v a r lo hi = true) :
    (∀ t : Rat, 0 ≤ t → t ≤ lo → r*r < dot (path p v a t) (path p v a t)) ∧
    dot (path p v a hi) (path p v a hi) ≤ r*r ∧ hi-lo ≤ 1/10000000 := by
  simp only [accepts, decide_eq_true_eq] at ok
  obtain ⟨_, _, _, _, width, hs, he, before, after⟩ := ok
  refine ⟨?_, after, width⟩
  intro t ht hle
  have := separation p v a lo t ht hle _ rfl hs he
  grind

-- Bind the time bracket to the solver's contact normal. The squared
-- residual uses a relative tolerance of 1e-8 on center displacement.
def observed (p v a : Vec) (r lo hi t : Rat) (n : Vec) : Bool :=
  let residual := sub (path p v a t) ⟨r*n.x,r*n.y,r*n.z⟩
  accepts p v a r lo hi && decide (lo ≤ t ∧ t ≤ hi ∧
    dot residual residual * 10000000000000000 ≤ r*r)

theorem bracket (p v a : Vec) (r lo hi t : Rat) (n : Vec)
    (ok : observed p v a r lo hi t n = true) : accepts p v a r lo hi = true := by
  exact (Bool.and_eq_true_iff.mp ok).1

example : accepts ⟨-2,0,0⟩ ⟨4,0,0⟩ ⟨0,0,0⟩ 1 (3/4) (3/4+1/100000000) = false := by decide +kernel

def lerpVec (a b : Vec) (t : Rat) : Vec :=
  ⟨(1-t)*a.x+t*b.x, (1-t)*a.y+t*b.y, (1-t)*a.z+t*b.z⟩

-- p and q are endpoint displacements for any pair of material points.
-- n and m are endpoint separating normals. The caller bounds the
-- projection error and the product of the two chord lengths.
theorem rotatingClear (p q n m : Vec) (t gap err travel actual : Rat)
    (start : 0 ≤ t) (finish : t ≤ 1)
    (left : gap ≤ dot n p) (right : gap ≤ dot m q)
    (cross : dot (sub m n) (sub q p) ≤ travel) (positive : 0 ≤ travel)
    (deviation : dot (lerpVec n m t) (lerpVec p q t) - err ≤ actual)
    (clear : 4*err + travel < 4*gap) : 0 < actual := by
  have chord : dot (lerpVec n m t) (lerpVec p q t) =
      (1-t)*dot n p + t*dot m q - t*(1-t)*dot (sub m n) (sub q p) := by
    unfold dot lerpVec sub
    grind
  rw [chord] at deviation
  have rev : 0 ≤ 1-t := by grind
  have l := Rat.mul_nonneg rev (show 0 ≤ dot n p-gap by grind)
  have r := Rat.mul_nonneg start (show 0 ≤ dot m q-gap by grind)
  have bound := Rat.mul_nonneg (Rat.mul_nonneg start rev)
    (show 0 ≤ travel-dot (sub m n) (sub q p) by grind)
  have slack := Rat.mul_nonneg (square (1-2*t)) positive
  grind

end Sweep
