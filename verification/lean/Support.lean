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

end Support
