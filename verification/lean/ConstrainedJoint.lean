-- Include after JointInertia and RotationReaction.
namespace Joint
open Contact Balance RotationReaction

def supportedBody (axis : Axis) (reaction : Vec) (s : Int) (b : BodySample)
    (loads : List (Reaction × Bool)) : Bool :=
  allowed axis b.spin0 && allowed axis b.spin1 && supported axis reaction &&
  balanced s { b with moment := add b.moment reaction } loads

private def projectSpin (axis : Option Axis) (w : Vec) : Vec :=
  match axis with
  | none => w
  | some .locked => ⟨0,0,0⟩
  | some .x => ⟨w.x,0,0⟩
  | some .y => ⟨0,w.y,0⟩
  | some .z => ⟨0,0,w.z⟩

-- For any rational t = n/d, clear denominators in the difference
-- between c + 2 g t + h t² and its stationary value c - g²/h.
theorem scalarMinimum (c g h n d : Int) :
    h*(c*d^2 + 2*g*n*d + h*n^2) - (h*c-g^2)*d^2 = (h*n+g*d)^2 := by
  grind

-- After eliminating translation, both spins must differ by u.
-- Project u onto B's allowed space. The rest must come from A.
-- A common spin can vary only in the intersection of the allowed
-- spaces, of dimension zero or one if either body is constrained.
private def restrictedPair (s inverse : Int) (a b : BodySample) (ra rb v u : Vec)
    (ax bx : Option Axis) : Bool :=
  let total := a.mass + b.mass
  let weight := 240*s^4*a.mass*b.mass
  let base := sub (projectSpin bx u) u
  let common := projectSpin ax (projectSpin bx ⟨s,s,s⟩)
  let cost := fun w =>
    let other := add w u
    let d := sub (add (mul s v) (cross w ra)) (cross other rb)
    total * (dot w (momentumAt s a w) + dot other (momentumAt s b other)) +
      weight * dot d d
  let c := cost base
  let den := 240*s^9*total
  near s (sub base (projectSpin ax base)) &&
  if dot common common = 0 then reciprocal s inverse c den
  else
    -- For cost(base + t common) = c + p t + q t², the minimum
    -- is c - p²/(4q). Evaluate at ±1 to clear all divisions.
    let plus := cost (add base common)
    let minus := cost (sub base common)
    let divisor := 8*(plus + minus - 2*c)
    decide (divisor > 0) &&
      reciprocal s inverse (divisor*c - (plus-minus)^2) (divisor*den)

def restrictedEffective (ax bx : Option Axis) (s inverse : Int) (row : Reaction)
    (a b : Option BodySample) : Bool :=
  let zero : Vec := ⟨0,0,0⟩
  let v := if row.kind = 3 then row.axis else zero
  let u := if row.kind = 2 then row.axis else zero
  decide (row.kind = 2 ∨ row.kind = 3) &&
  match a, b with
  | none, none => false
  | some body, none => near s (sub u (projectSpin ax u)) && anchored s inverse body row.armA v u
  | none, some body => near s (sub u (projectSpin bx u)) && anchored s inverse body row.armB v u
  | some first, some second => restrictedPair s inverse first second row.armA row.armB v u ax bx

end Joint
