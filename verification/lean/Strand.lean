-- Included after Sweep.lean for the common vector and square lemmas.
namespace Sweep

-- A fixed pair of points on two moving tapered links has a constant
-- combined width and affine relative displacement over each substep.
theorem strandChord (x y : Vec) (r t : Rat) :
    let z : Vec := ⟨(1-t)*x.x+t*y.x,(1-t)*x.y+t*y.y,(1-t)*x.z+t*y.z⟩
    dot z z - r = (1-t)*(dot x x-r) + t*(dot y y-r) -
      t*(1-t)*dot (sub y x) (sub y x) := by
  dsimp [dot,sub]
  grind

-- a,b are nonnegative lower bounds on the square roots of the
-- endpoint gaps. The relative squared travel cannot exceed (a+b)^2.
theorem strandClear (f g a b d t : Rat)
    (left : a*a ≤ f) (right : b*b ≤ g) (travel : d ≤ (a+b)*(a+b))
    (start : 0 ≤ t) (finish : t ≤ 1) :
    0 ≤ (1-t)*f + t*g - t*(1-t)*d := by
  have rev : 0 ≤ 1-t := by grind
  have l := Rat.mul_nonneg rev (show 0 ≤ f-a*a by grind)
  have h := Rat.mul_nonneg start (show 0 ≤ g-b*b by grind)
  have bound := Rat.mul_nonneg (Rat.mul_nonneg start rev)
    (show 0 ≤ (a+b)*(a+b)-d by grind)
  have remainder := square ((1-t)*a-t*b)
  grind

end Sweep
