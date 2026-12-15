import Std

namespace VelocityDrive

-- All fields share one binary denominator. Load and cap are axial
-- accelerations. The observed impulse is in physical momentum units.
structure Sample where
  seconds : Int
  mass : Int
  damping : Int
  target : Int
  load : Int
  cap : Int
  initialSpeed : Int
  finalSpeed : Int
  travel : Int
  impulse : Int
  leading : Int
  trailing : Int

def near (s a b : Int) : Bool :=
  decide ((a - b).natAbs * 10^10 ≤ s)

-- Evaluate sum (-z)^k / (k+offset)! without calling exp or log.
-- For 0 ≤ z ≤ 1, the first omitted term after k=18 is at most 1/20!.
def series (s z offset : Int) : Nat → Int → Int → Int
  | 0, _, total => total
  | n+1, term, total =>
    let next := (-term * z) / (s * (offset + 18 - n))
    series s z offset n next (total + next)

-- Halve z until the series argument is at most one. Combining two
-- equal time segments doubles the argument without increasing the degree.
def factors (s z : Int) : Int × Int :=
  (series s z 1 18 s s, series s z 2 18 (s/2) (s/2))

def twice (s z : Int) (half : Int × Int) : Int × Int :=
  let (a,b) := half
  (a - z*a*a / (4*s*s), b/2 + a*a / (4*s))

def scaledFactors (s z : Int) : Int × Int :=
  if z ≤ s then factors s z
  else if z ≤ 2*s then twice s z (factors s (z/2))
  else twice s z (twice s (z/2) (factors s (z/4)))

def boundary (s outer inner cap duration : Int) : Bool :=
  if duration = 0 then decide (inner.natAbs ≤ cap + s / 10^10)
  else decide (outer.natAbs ≥ cap) && near s inner (if outer < 0 then -cap else cap)

def accepts (s : Int) (r : Sample) : Bool :=
  let h := r.seconds - r.leading - r.trailing
  let demand := fun v => r.damping * (r.target - v) / s
  let start := demand r.initialSpeed
  let finish := demand r.finalSpeed
  let signCap := fun d => if d < 0 then -r.cap else r.cap
  let a := r.load + signCap start
  let b := r.load + signCap finish
  let u := r.initialSpeed + a * r.leading / s
  let v := r.finalSpeed - b * r.trailing / s
  let z := r.damping * h / s
  let valid := decide (s ≥ 2^64 ∧ r.seconds > 0 ∧ r.mass > 0 ∧ r.damping > 0 ∧
    r.cap > 0 ∧ r.leading ≥ 0 ∧ r.trailing ≥ 0 ∧ h ≥ 0 ∧ r.damping * h ≤ 4*s*s)
  let balance := near s r.impulse (r.mass * (r.finalSpeed - r.initialSpeed - r.load * r.seconds / s) / s)
  let bounded := decide (r.impulse.natAbs * s * s ≤ r.mass * r.cap * r.seconds + s*s*s / 10^10)
  valid && balance && bounded &&
  if h = 0 then
    -- A single constant-effort segment must remain on the same side.
    decide (r.trailing = 0 ∧ start.natAbs ≥ r.cap ∧ finish.natAbs ≥ r.cap ∧
      signCap start = signCap finish) &&
    near s u r.finalSpeed && near s r.travel ((r.initialSpeed + u) * r.seconds / (2*s))
  else
    let boundaries := boundary s start (demand u) r.cap r.leading &&
      boundary s finish (demand v) r.cap r.trailing
    let kick := (r.load + demand u) * h / s
    let (speedFactor, driftFactor) := scaledFactors s z
    let change := kick * speedFactor / s
    let mean := u + kick * driftFactor / s
    let dx := ((r.initialSpeed + u) * r.leading + 2 * mean * h +
      (v + r.finalSpeed) * r.trailing) / (2*s)
    boundaries && near s (u + change) v && near s dx r.travel

end VelocityDrive
