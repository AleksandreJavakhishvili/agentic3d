-- Include after Control and VelocityDrive.
namespace Joint

structure Proposal where
  load : Int
  leading : Int
  trailing : Int
  impulse : Int
  drift : Int

-- The scalar drive works in units of speed change. Undo this row's
-- response from the final endpoint velocities, keeping all other rows
-- and contacts. Check the proposed free solution before stop projection.
def integrated (p : Proposal) (s h : Int) (r : Reaction) (c : Control) : Bool :=
  let speed := rate s r c
  let final := speed / (s*s)
  let free := final - (r.drive+r.stop)*c.inverseMass/s
  let kick := p.load*h/s
  let initial := free - kick
  let trial := free + p.impulse
  let travel := (2*initial + kick + 2*p.drift)*h/(2*s)
  let cap := r.effort*c.inverseMass/s
  let prediction : VelocityDrive.Sample :=
    ⟨h, s, c.damping, c.target, p.load, cap, initial, trial, travel, p.impulse, p.leading, p.trailing⟩
  let projected := if r.stop = 0 then VelocityDrive.near s trial final
    else driveLaw s h speed r c &&
      decide ((r.stop > 0 ∧ trial ≤ final) ∨ (r.stop < 0 ∧ trial ≥ final))
  decide (s > 0 ∧ h > 0 ∧ (r.kind = 2 ∨ r.kind = 3) ∧ c.inverseMass > 0 ∧ c.stiffness = 0) &&
    VelocityDrive.accepts s prediction && projected && stopLaw s h speed r c

end Joint
