import Std

namespace Impact

-- Integer units allow a common denominator for any finite set of
-- rational masses and velocities. Energy here is twice kinetic energy.
def momentum (a b u v : Int) := a*u + b*v
def energy (a b u v : Int) := a*u*u + b*v*v

theorem decomposition (a b u v : Int) :
    (a+b) * energy a b u v =
    momentum a b u v ^ 2 + a*b*(u-v)^2 := by
  unfold momentum energy
  grind

-- Recover each outgoing velocity from the two invariants without
-- dividing by the total mass. This also describes signed residuals.
theorem velocityBalance (a b u v x y t dp ds : Int)
    (hp : momentum a b x y = momentum a b u v + dp)
    (hs : x-y = t+ds) :
    (a+b)*x - (momentum a b u v + b*t) = dp+b*ds ∧
    (a+b)*y - (momentum a b u v - a*t) = dp-a*ds := by
  have p : dp = momentum a b x y - momentum a b u v := by omega
  have s : ds = x-y-t := by omega
  rw [p, s]
  unfold momentum
  constructor <;> grind

-- The errors in the two observed invariants determine the entire energy
-- discrepancy. t is the target relative speed, dp and ds are signed errors.
theorem energyBalance (a b u v x y t dp ds : Int)
    (hp : momentum a b x y = momentum a b u v + dp)
    (hs : x-y = t+ds) :
    (a+b) * (energy a b x y - energy a b u v) =
      dp*(2*momentum a b u v + dp) +
      a*b*(t^2 - (u-v)^2 + ds*(2*t + ds)) := by
  rw [Int.mul_sub, decomposition, decomposition, hp, hs]
  grind

theorem passiveImpact (a b u v x y t : Int)
    (ha : 0 < a) (hb : 0 < b)
    (hp : momentum a b x y = momentum a b u v)
    (hs : x-y = t) (ht : t^2 ≤ (u-v)^2) :
    energy a b x y ≤ energy a b u v := by
  have h := energyBalance a b u v x y t 0 0 (by simpa using hp) (by simpa using hs)
  simp at h
  have diff : t^2 - (u-v)^2 ≤ 0 := by omega
  have bound := Int.mul_nonpos_of_nonneg_of_nonpos
    (Int.mul_nonneg (Int.le_of_lt ha) (Int.le_of_lt hb)) diff
  apply Decidable.byContradiction
  intro bad
  have gain : 0 < energy a b x y - energy a b u v := by omega
  have pos := Int.mul_pos (Int.add_pos ha hb) gain
  omega

-- All seven arguments are integer observations, with mass in eighths,
-- restitution in quarters and velocity in units of 2^(-64) mm/s.
def scale : Int := 18446744073709551616

def within (err limit : Int) : Bool := decide (-limit ≤ err ∧ err ≤ limit)

-- Four times the target keeps fractional restitution exact.
def target4 (speed e : Int) : Int :=
  if speed ≥ 0 then 4*speed else if speed < -scale then -e*speed else 0

private theorem squareNonnegative (s : Int) : 0 ≤ s*s := by
  by_cases sign : 0 ≤ s
  · exact Int.mul_nonneg sign sign
  · have h : 0 ≤ -s := by omega
    rw [show s*s = -s * -s by grind]
    exact Int.mul_nonneg h h

theorem targetBound (speed e : Int) (lo : 0 ≤ e) (hi : e ≤ 4) :
    (target4 speed e)^2 ≤ (4*speed)^2 := by
  unfold target4
  split
  · exact Int.le_refl _
  · split
    · have h : 0 ≤ (4-e)*(4+e) := Int.mul_nonneg (by omega) (by omega)
      have pos : 0 ≤ speed*speed := squareNonnegative speed
      have diff : (4*speed)^2 - (-e*speed)^2 = (4-e)*(4+e)*(speed*speed) := by grind
      have := Int.mul_nonneg h pos
      omega
    · have sq (s : Int) : s^2 = s*s := by grind
      rw [sq, sq, Int.zero_mul]
      exact squareNonnegative _

theorem centralImpact (a b u v x y e : Int)
    (ha : 0 < a) (hb : 0 < b) (lo : 0 ≤ e) (hi : e ≤ 4)
    (hp : momentum a b x y = momentum a b u v)
    (hs : 4*(x-y) = target4 (u-v) e) :
    energy a b x y ≤ energy a b u v := by
  apply passiveImpact a b u v x y (x-y) ha hb hp rfl
  have bound := targetBound (u-v) e lo hi
  have sq (s : Int) : (4*s)^2 = 16*s^2 := by grind
  rw [← hs, sq, sq] at bound
  omega

def accepts (a b u v e x y : Int) : Bool :=
  decide (0 < a ∧ 0 < b ∧ 0 ≤ e ∧ e ≤ 4) &&
  within ((4*(x-y) - target4 (u-v) e) * 100000000000) (4*scale) &&
  within ((momentum a b x y - momentum a b u v) * 10000000000) (8*scale) &&
  decide ((energy a b x y - energy a b u v) * 1000000000 ≤ 8*scale*scale)

end Impact
