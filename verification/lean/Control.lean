-- Use final endpoint motion from the same observations as Joint.balanced.
namespace Joint
open Contact Balance

structure Control where
  coordinate : Int
  inverseMass : Int
  target : Int
  damping : Int
  stiffness : Int
  lower : Int
  upper : Int
  va : Vec
  wa : Vec
  vb : Vec
  wb : Vec

-- Final scalar speed at scale s³. A slider's first lever includes travel
-- along the rotating axis. Angular rates are world-space radians/s.
def rate (s : Int) (r : Reaction) (c : Control) : Int :=
  let point := fun v w arm => add (mul s v) (cross w arm)
  let relative := if r.kind = 2 then mul s (sub c.wb c.wa)
    else sub (point c.vb c.wb r.armB) (point c.va c.wa r.armA)
  dot r.axis relative

-- Check the saturated implicit drive at the final speed. Clearing
-- denominators avoids floating-point division by the inverse mass.
def driveLaw (s h speed : Int) (r : Reaction) (c : Control) : Bool :=
  let input := if c.stiffness = 0 then c.damping*c.target
    else c.stiffness*(c.target-c.coordinate)
  let gain := s*c.damping+h*c.stiffness
  let request := h*(s^3*input-gain*speed)
  let cap := s^3*h*r.effort*c.inverseMass
  let actual := s^4*r.drive*c.inverseMass
  let diff := actual - max (-cap) (min cap request)
  decide (c.inverseMass > 0 ∧ c.stiffness ≥ 0 ∧
    ((r.effort = 0 ∧ c.damping = 0 ∧ c.stiffness = 0 ∧ c.target = 0) ∨
      (r.effort > 0 ∧ c.damping > 0)) ∧
    diff.natAbs * 10^12 ≤ 10000*s^6 + actual.natAbs)

-- Complementarity. A stop can push inward only at the corresponding
-- predictive travel boundary. Existing penetration may only decrease.
def stopLaw (s h speed : Int) (r : Reaction) (c : Control) : Bool :=
  if !r.limited then decide (r.stop = 0 ∧ c.lower = 0 ∧ c.upper = 0)
  else
    let travel := h*speed
    let lo := s^3 * min 0 (c.lower-c.coordinate)
    let hi := s^3 * max 0 (c.upper-c.coordinate)
    let near := fun x : Int => x * 10^8 ≤ s^4
    decide (c.lower < c.upper ∧ c.lower ≤ 0 ∧ c.upper ≥ 0 ∧
      (c.stiffness = 0 ∨ (c.lower ≤ c.target ∧ c.target ≤ c.upper)) ∧
      near (lo-travel) ∧ near (travel-hi) ∧
      (r.stop ≤ 0 ∨ near (travel-lo)) ∧ (r.stop ≥ 0 ∨ near (hi-travel)))

def controlled (s h : Int) (r : Reaction) (c : Control) : Bool :=
  let speed := rate s r c
  decide (s > 0 ∧ h > 0 ∧ (r.kind = 2 ∨ r.kind = 3)) &&
  driveLaw s h speed r c && stopLaw s h speed r c

end Joint
namespace Joint
-- For a single scalar solve use changes in speed as impulse units.
-- The capped controller is decreasing and the stop can only push inward.
def command (bias gain cap v : Rat) :=
  if bias - gain*v < -cap then -cap else
    if cap < bias - gain*v then cap else bias - gain*v

def solution (free bias gain cap lo hi v stop : Rat) : Prop :=
  lo ≤ v ∧ v ≤ hi ∧ (lo < v → stop ≤ 0) ∧ (v < hi → 0 ≤ stop) ∧
    v = free + command bias gain cap v + stop

theorem ordered (free bias gain cap lo hi x y p q : Rat) (hg : 0 ≤ gain) (hc : 0 ≤ cap)
    (a : solution free bias gain cap lo hi x p)
    (b : solution free bias gain cap lo hi y q) : x ≤ y := by
  apply Classical.byContradiction
  intro h
  have lower : y < x := by grind
  have product := Rat.mul_nonneg hg (show 0 ≤ x-y by grind)
  have decreasing : bias - gain*x ≤ bias - gain*y := by grind
  have monotone : command bias gain cap x ≤ command bias gain cap y := by
    unfold command
    repeat' split
    all_goals grind
  have hp := a.2.2.1 (show lo < x by have := b.1; grind)
  have hq := b.2.2.2.1 (show y < hi by have := a.2.1; grind)
  have hx := a.2.2.2.2
  have hy := b.2.2.2.2
  grind

theorem unique (free bias gain cap lo hi x y p q : Rat) (hg : 0 ≤ gain) (hc : 0 ≤ cap)
    (a : solution free bias gain cap lo hi x p)
    (b : solution free bias gain cap lo hi y q) : x = y ∧ p = q := by
  have h1 := ordered _ _ _ _ _ _ _ _ _ _ hg hc a b
  have h2 := ordered _ _ _ _ _ _ _ _ _ _ hg hc b a
  have e : x = y := by grind
  subst y
  unfold solution at *
  grind
end Joint
