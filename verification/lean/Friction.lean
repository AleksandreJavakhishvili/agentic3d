import Std

namespace Friction

private theorem square (s : Int) : 0 ≤ s*s := by
  by_cases h : 0 ≤ s
  · exact Int.mul_nonneg h h
  · have sign : 0 ≤ -s := by omega
    rw [show s*s = -s * -s by grind]
    exact Int.mul_nonneg sign sign

-- With final slip (u,v), an impulse (j,k) satisfying the signed
-- saturation condition minimizes work over ALL feasible alternatives.
-- If slip is zero, all alternatives give the same dot product.
theorem minimumWork (u v j k p q budget : Int)
    (disk : p*p + q*q ≤ budget*budget)
    (opposes : j*u + k*v ≤ 0)
    (sat : (j*u+k*v)*(j*u+k*v) = budget*budget*(u*u+v*v)) :
    j*u + k*v ≤ p*u + q*v := by
  have slack : 0 ≤ budget*budget - (p*p + q*q) := by omega
  have speed : 0 ≤ u*u+v*v := Int.add_nonneg (square u) (square v)
  have gap := Int.add_nonneg (Int.mul_nonneg slack speed) (square (p*v-q*u))
  have identity : budget*budget*(u*u+v*v) - (p*u+q*v)*(p*u+q*v) =
      (budget*budget-(p*p+q*q))*(u*u+v*v) + (p*v-q*u)*(p*v-q*u) := by grind
  apply Decidable.byContradiction
  intro bad
  have h : 0 < (j*u+k*v)-(p*u+q*v) := by omega
  have g : 0 < -(p*u+q*v)-(j*u+k*v) := by omega
  have pos := Int.mul_pos h g
  have diff : ((j*u+k*v)-(p*u+q*v))*(-(p*u+q*v)-(j*u+k*v)) =
      (p*u+q*v)*(p*u+q*v) - (j*u+k*v)*(j*u+k*v) := by grind
  omega

-- Unit mass, arm (-1,0,0), zero initial spin. j and k are the
-- tangential impulses. iy and iz are principal inverse moments.
theorem energyChange (y z j k iy iz : Int) :
    (y+j)^2 + (z+k)^2 + iy*k^2 + iz*j^2 - (y^2+z^2) =
      2*(j*(y+j+iz*j) + k*(z+k+iy*k)) - ((1+iz)*j^2 + (1+iy)*k^2) := by
  grind

theorem passiveFriction (y z j k iy iz : Int)
    (hy : 0 ≤ iy) (hz : 0 ≤ iz)
    (opposes : j*(y+j+iz*j) + k*(z+k+iy*k) ≤ 0) :
    (y+j)^2 + (z+k)^2 + iy*k^2 + iz*j^2 ≤ y^2+z^2 := by
  have sq (s : Int) : 0 ≤ s^2 := by
    rw [show s^2 = s*s by grind]
    exact square s
  have a := Int.mul_nonneg (show 0 ≤ 1+iz by omega) (sq j)
  have b := Int.mul_nonneg (show 0 ≤ 1+iy by omega) (sq k)
  have h := energyChange y z j k iy iz
  omega

-- The generator emits velocities, spins and impulses scaled by 2^64.
-- m is four times the coefficient. The normal load is two.
def accepts (s m y z iy iz x vy vz wx wy wz load j k : Int) : Bool :=
  let u := vy-wz
  let v := vz+wy
  let cap := m*s/2
  let tol := s*s/1000000000
  let bound := tol-(j*u+k*v)
  let small := fun (r : Int) => decide (-s ≤ r*10000000000 ∧ r*10000000000 ≤ s)
  decide (s > 0 ∧ m ≥ 0 ∧ iy > 0 ∧ iz > 0) &&
  small x && small (load-2*s) && small wx &&
  small (vy-y-j) && small (vz-z-k) && small (wy-iy*k) && small (wz+iz*j) &&
  decide (j*j+k*k ≤ cap*cap+tol ∧ bound ≥ 0 ∧ cap*cap*(u*u+v*v) ≤ bound*bound)

end Friction
