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
def accepts (scale : Int) (s : Sample) : Bool :=
  let cap := s.maxEffort * s.seconds
  let diff := 2000000 * scale * s.workJ - s.impulse * (s.initialSpeed + s.finalSpeed)
  decide (0 < scale ∧ 0 < s.seconds ∧ 0 < s.maxEffort ∧
    s.impulse.natAbs * scale * 1000000000000 ≤ cap * 1000000000001 ∧
    diff.natAbs * 1000000000 ≤ 2 * scale * scale)

end Motor
