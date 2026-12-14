import Std

namespace Bent

-- In one tangent dimension the endpoint opposing slip minimizes work
-- for every feasible impulse. Sticking has zero slip and zero work.
theorem slidingWork (slip cap other : Int)
    (lower : -cap ≤ other) (upper : other ≤ cap) :
    (if slip > 0 then -cap else cap)*slip ≤ other*slip := by
  split
  · exact Int.mul_le_mul_of_nonneg_right lower (by omega)
  · exact Int.mul_le_mul_of_nonpos_right upper (by omega)

def near (unit residual : Int) : Bool :=
  decide (-unit ≤ residual*100000000 ∧ residual*100000000 ≤ unit)

-- Normal load, tangential impulse and relative slip share one scale.
-- The coefficient of friction is m/20.
def contact (s m n t slip : Int) : Bool :=
  decide (n > 0 ∧ 20*t ≤ m*n + s/100000000 ∧ -20*t ≤ m*n + s/100000000) &&
  (near s slip || near s (20*t + (if slip > 0 then m*n else -m*n)))

-- Ten times the kinetic energy of a unit mass, including spin.
def energy (x y w : Int) := 5*(x*x+y*y)+2*w*w

-- Reconstruct both contact impulses from the outside spheres' motion.
-- The middle mass is 1/1000. Each unit sphere has inertia 2/5 of its mass.
def accepts (s p q m lx ly lw mx my mw rx ry rw : Int) : Bool :=
  let v := 120*s
  let n := p*rx+q*ry
  let t := p*ry-q*rx
  let slip := p*(ry-my)-q*(rx-mx)-25*(rw+mw)
  decide (s > 0 ∧ p*p+q*q = 625 ∧ m ≥ 0) &&
  decide (1000*(energy lx ly lw + energy rx ry rw) + energy mx my mw ≤
    1000*energy v 0 0 + s*s/100000) &&
  near s (mx-lx-v) && near (25*s) (p*(rx-mx)+q*(ry-my)) &&
  near s (1000*(lx+rx-v)+mx) && near s (1000*(ly+ry)+my) &&
  near s (2*lw-5*ly) && near (25*s) (50*rw+5*t) &&
  near (25*s) (25*mw + 2500*(t-25*ly)) &&
  contact s m (v-lx) (-ly) (my-ly-lw-mw) && contact (25*s) m n t slip

end Bent
