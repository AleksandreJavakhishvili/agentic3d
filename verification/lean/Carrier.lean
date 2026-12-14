-- Include after Contact and Balance. All observations use the same
-- binary scale s within a tick. Input orientations are (xyz,w).
namespace Carrier
open Contact Balance

structure Motion where
  velocity : Vec
  spin : Vec
  xyz : Vec
  w : Int

def rotate (q : Vec) (w : Int) (v : Vec) : Vec :=
  add (mul (w*w-dot q q) v)
    (add (mul (2*dot q v) q) (mul (2*w) (cross q v)))

def unit (s : Int) (b : Motion) : Bool :=
  decide ((dot b.xyz b.xyz + b.w*b.w - s*s).natAbs * 1000000000000 ≤ (s*s).natAbs)

-- Twelve times world angular momentum of a uniform box, scaled by s^8.
-- The two quaternion products contribute two powers of s each.
def angular (dims : Vec) (mass : Int) (b : Motion) : Vec :=
  let spin := rotate (mul (-1) b.xyz) b.w b.spin
  let x := dims.x*dims.x
  let y := dims.y*dims.y
  let z := dims.z*dims.z
  let localL : Vec := ⟨(y+z)*spin.x,(z+x)*spin.y,(x+y)*spin.z⟩
  mul mass (rotate b.xyz b.w localL)

-- The reported averages are in N and N mm. Convert to kg mm/s
-- and kg mm²/s over the entire tick before comparing momenta.
def accepts (s mass dt : Int) (dims : Vec) (a b : Motion) (force moment : Vec) : Bool :=
  let s2 := s*s
  let factor := 12*s2*s2*s2
  decide (s > 0 ∧ mass > 0 ∧ dt > 0 ∧ dims.x > 0 ∧ dims.y > 0 ∧ dims.z > 0) &&
  unit s a && unit s b &&
  near s2 (sub (mul mass (sub b.velocity a.velocity)) (mul (1000*dt) force)) &&
  near (factor*s2) (sub (sub (angular dims mass b) (angular dims mass a))
    (mul (factor*1000*dt) moment))

end Carrier
