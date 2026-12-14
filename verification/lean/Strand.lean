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

namespace Strand
open Sweep

-- A signed impulse along a unit normal changes the node's momentum
-- and twice its kinetic energy. Tangential velocity can be arbitrary.
theorem nodeWork (v n : Vec) (m inv j : Rat)
    (unit : dot n n = 1) (inverse : m*inv = 1) :
    let out : Vec := ⟨v.x+inv*j*n.x,v.y+inv*j*n.y,v.z+inv*j*n.z⟩
    m*(dot out n-dot v n) = j ∧
    m*(dot out out-dot v v) = 2*j*dot v n + inv*j*j := by
  dsimp [dot] at *
  grind

-- p,r and q,h are the mobile weights on the left and right.
-- A moving pin contributes to approach, but has zero inverse mass.
def work (v inv j : Rat) := 2*j*v + inv*j*j

theorem projection (a b c d p q r h l k pin j : Rat)
    (positive : 0 ≤ l*p*p+k*q*q+l*r*r+k*h*h)
    (solve : a*p-b*q+c*r-d*h+pin + j*(l*p*p+k*q*q+l*r*r+k*h*h) = 0) :
    (a+l*p*j)*p-(b-k*q*j)*q+(c+l*r*j)*r-(d-k*h*j)*h+pin = 0 ∧
    work a l (p*j) + work b k (-q*j) + work c l (r*j) + work d k (-h*j)
      ≤ -2*j*pin := by
  have loss := Rat.mul_nonneg (square j) positive
  constructor
  · grind
  · have identity : work a l (p*j) + work b k (-q*j) + work c l (r*j) + work d k (-h*j)
        = -2*j*pin - j*j*(l*p*p+k*q*q+l*r*r+k*h*h) := by
      unfold work
      grind
    rw [identity]
    exact (show ∀ x y : Rat, 0 ≤ y → x-y ≤ x by grind) _ _ loss

theorem freeMomentum (p q r h j : Rat) (left : p+r = 1) (right : q+h = 1) :
    p*j-q*j+r*j-h*j = 0 := by grind

end Strand
