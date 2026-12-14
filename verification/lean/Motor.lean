import Std

namespace Motor

-- For an isolated constant-inertia coordinate the midpoint impulse work
-- equals the kinetic energy change. This also covers negative work.
theorem midpoint (mass start finish impulse : Rat)
    (balance : impulse = mass * (finish - start)) :
    impulse * (start + finish) = mass * finish * finish - mass * start * start := by
  grind

structure Sample where
  seconds : Int
  maxEffort : Int
  impulse : Int
  initialSpeed : Int
  finalSpeed : Int
  workJ : Int

-- Exact integer tests on common-denominator observations. Allow one
-- trillionth relative slack in the effort limit and 1e-15 J in the work.
def bounded (scale seconds effort impulse : Int) : Bool :=
  decide (impulse.natAbs * scale * 1000000000000 ≤ effort * seconds * 1000000000001)

def accepts (scale : Int) (s : Sample) : Bool :=
  let diff := 2000000 * scale * s.workJ - s.impulse * (s.initialSpeed + s.finalSpeed)
  bounded scale s.seconds s.maxEffort s.impulse &&
  decide (0 < scale ∧ 0 < s.seconds ∧ 0 < s.maxEffort ∧
    diff.natAbs * 1000000000 ≤ 2 * scale * scale)

-- A stationary motor opposes a constant axial force (kg mm/s²).
-- Check the interval endpoints independently of the work formula.
def holds (scale force start finish : Int) (s : Sample) : Bool :=
  let net := scale * s.impulse + force * s.seconds
  accepts scale s &&
  decide (net.natAbs * 10^10 ≤ scale * scale ∧
    (finish - start).natAbs * 10^10 ≤ scale ∧
    s.initialSpeed.natAbs * 10^10 ≤ scale ∧ s.finalSpeed.natAbs * 10^10 ≤ scale ∧
    s.workJ.natAbs * 10^15 ≤ scale)

end Motor
