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

end Support
