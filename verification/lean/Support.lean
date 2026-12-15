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

end Support
