-- World-frame rotational constraint at the center of mass. A reaction is
-- an angular impulse, in the same units as angular momentum.
namespace RotationReaction
open Contact Balance

inductive Axis where
  | x | y | z | locked

def allowed (axis : Axis) (w : Vec) : Bool :=
  match axis with
  | .x => decide (w.y = 0 ∧ w.z = 0)
  | .y => decide (w.x = 0 ∧ w.z = 0)
  | .z => decide (w.x = 0 ∧ w.y = 0)
  | .locked => decide (w.x = 0 ∧ w.y = 0 ∧ w.z = 0)

def supported (axis : Axis) (r : Vec) : Bool :=
  match axis with
  | .x => decide (r.x = 0)
  | .y => decide (r.y = 0)
  | .z => decide (r.z = 0)
  | .locked => true

-- A stationary rotor also needs the support check. Zero work alone
-- would allow arbitrary torque along a free axis when spin vanishes.
theorem noWork (a : Axis) (w r : Vec)
    (hw : allowed a w = true) (hr : supported a r = true) : dot w r = 0 := by
  cases a <;> simp [allowed, supported, dot] at * <;> grind

def accepts (s : Int) (axis : Axis) (r : Vec) (b : Body) (loads : List Load) : Bool :=
  let corrected := { b.final with l := sub b.final.l r }
  allowed axis b.initial.w && allowed axis b.final.w && supported axis r &&
    balanced s ⟨b.initial, corrected⟩ loads

end RotationReaction
