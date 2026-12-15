-- Arms start at a point on the support edge. Gravity here is the uniform
-- effective acceleration, including the imposed translational acceleration.
namespace Support
open Contact Balance Mechanical

-- For a counterclockwise edge the interior lies to its left. Keep the
-- factor -g.z in the projected point to avoid division and normalization.
def projectedMoment (dx dy : Int) (g r : Vec) : Int :=
  dx * (-g.z * r.y + r.z * g.y) - dy * (-g.z * r.x + r.z * g.x)

-- Summing the restoring torque of every load gives the signed edge
-- determinant of the projected first moment. Dividing by edge length
-- yields normal force times signed distance for a downward load.
theorem edgeBalance (dx dy : Int) (g : Vec) (parts : List (Int × Vec)) :
    (parts.map (fun p => -dot ⟨dx,dy,0⟩ (cross p.2 (mul p.1 g)))).sum =
      projectedMoment dx dy g (firstMoment parts) := by
  induction parts with
  | nil => simp [projectedMoment, firstMoment]
  | cons p tail ih =>
    have step : firstMoment (p :: tail) = add (mul p.1 p.2) (firstMoment tail) := rfl
    simp only [List.map_cons, List.sum_cons, step, ih]
    unfold projectedMoment dot cross mul add
    simp only
    grind

-- For a quadratic trajectory, the nonuniform three-sample formula
-- recovers the acceleration. Positions are doubled to clear the 1/2.
theorem sampledQuadratic (x v a left right : Int) :
    let p := fun t : Int => 2*x + 2*v*t + a*t*t
    left * (p right - p 0) - right * (p 0 - p (-left)) =
      a * left * right * (left + right) := by
  dsimp
  grind

-- For a nonzero normal force, divide the pressure point and residual
-- yaw by force.z. Their combined moment recovers all three components.
theorem pressureBalance (force moment : Vec) :
    let point : Vec := ⟨-moment.y, moment.x, 0⟩
    let yaw := force.z*moment.z - (cross point force).z
    add (cross point force) ⟨0,0,yaw⟩ = mul force.z moment := by
  dsimp [add, cross, mul]
  congr 1 <;> grind

-- Mass elements are fixed in the rotating body. Arms are measured
-- from its mass center, all vectors expressed in the same instantaneous axes.
def intrinsic (parts : List (Int × Vec)) (accel : Vec → Vec) : Vec :=
  parts.foldr (fun p rest => add (mul p.1 (cross p.2 (accel p.2))) rest) ⟨0,0,0⟩

def tensorTimes (parts : List (Int × Vec)) (v : Vec) : Vec :=
  intrinsic parts (cross v)

-- Sum the moment of each tangential and centripetal acceleration.
-- The result depends only on the tensor and angular motion.
theorem spinBalance (parts : List (Int × Vec)) (w a : Vec) :
    intrinsic parts (fun r => add (cross a r) (cross w (cross w r))) =
    add (tensorTimes parts a) (cross w (tensorTimes parts w)) := by
  induction parts with
  | nil => simp [tensorTimes, intrinsic, cross, add]
  | cons p tail ih =>
    unfold tensorTimes at ih ⊢
    have step (f : Vec → Vec) : intrinsic (p :: tail) f =
        add (mul p.1 (cross p.2 (f p.2))) (intrinsic tail f) := rfl
    simp only [step, ih]
    unfold add mul cross
    simp only
    congr 1 <;> grind

-- One vertex at (x,y) contributes its position, horizontal traction
-- and yaw. A linear score on these five coordinates reduces to a disk
-- minimization with the last coefficient folded into the two directions.
def tractionScore (a b c d e x y u v : Int) :=
  a*x + b*y + c*u + d*v + e*(x*v-y*u)

theorem minimumTraction (a b c d e x y u v p q budget : Int)
    (disk : p*p + q*q ≤ budget*budget)
    (opposes : u*(c-e*y) + v*(d+e*x) ≤ 0)
    (sat : (u*(c-e*y)+v*(d+e*x))*(u*(c-e*y)+v*(d+e*x)) =
      budget*budget*((c-e*y)*(c-e*y)+(d+e*x)*(d+e*x))) :
    tractionScore a b c d e x y u v ≤ tractionScore a b c d e x y p q := by
  have h := Friction.minimumWork (c-e*y) (d+e*x) u v p q budget disk opposes sat
  have rewriteScore (s t : Int) : tractionScore a b c d e x y s t =
      a*x + b*y + (s*(c-e*y)+t*(d+e*x)) := by unfold tractionScore; grind
  rw [rewriteScore, rewriteScore]
  exact Int.add_le_add_left h _

-- A strict gap at every vertex survives all nonnegative load shares.
theorem separated (points : List (Int × Int)) (target gap : Int)
    (valid : ∀ p ∈ points, 0 ≤ p.1 ∧ target + gap ≤ p.2) :
    (points.map Prod.fst).sum * (target + gap) ≤
      (points.map (fun p => p.1 * p.2)).sum := by
  induction points with
  | nil => simp
  | cons p tail ih =>
    have head := valid p (by simp)
    have rest := ih (fun q h => valid q (by simp [h]))
    simp only [List.map_cons, List.sum_cons, Int.add_mul]
    exact Int.add_le_add (Int.mul_le_mul_of_nonneg_left head.2 head.1) rest

end Support
