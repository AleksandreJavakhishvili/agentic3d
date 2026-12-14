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

def unitRotation (s : Int) (xyz : Vec) (w : Int) : Bool :=
  decide ((dot xyz xyz + w*w - s*s).natAbs * 1000000000000 ≤ (s*s).natAbs)

def unit (s : Int) (b : Motion) : Bool := unitRotation s b.xyz b.w

-- 240 times world angular momentum, scaled by s^8. The common
-- denominator handles a box, ball or Z cylinder using full dimensions.
-- The two quaternion products contribute two powers of s each.
def angular (shape : Nat) (dims : Vec) (mass : Int) (b : Motion) : Vec :=
  let spin := rotate (mul (-1) b.xyz) b.w b.spin
  let x := dims.x*dims.x
  let y := dims.y*dims.y
  let z := dims.z*dims.z
  let d := max x y
  let principal : Vec :=
    if shape = 0 then ⟨20*(y+z),20*(z+x),20*(x+y)⟩
    else if shape = 1 then
      let i := 24 * max d z
      ⟨i,i,i⟩
    else ⟨15*d+20*z,15*d+20*z,30*d⟩
  let localL : Vec := ⟨principal.x*spin.x,principal.y*spin.y,principal.z*spin.z⟩
  mul mass (rotate b.xyz b.w localL)

structure Load where
  force : Vec
  moment : Vec

-- The reported averages are in N and N mm. Convert to kg mm/s
-- and kg mm²/s over the entire tick before comparing momenta.
def accepts (s mass dt : Int) (shape : Nat) (dims : Vec) (a b : Motion) (loads : List Carrier.Load)
    (reaction : Vec := ⟨0,0,0⟩) : Bool :=
  let s2 := s*s
  let factor := 240*s2*s2*s2
  let zero : Vec := ⟨0,0,0⟩
  let force := loads.foldl (fun sum l => add sum l.force) zero
  let moment := loads.foldl (fun sum l => add sum l.moment) zero
  decide (shape ≤ 2 ∧ s > 0 ∧ mass > 0 ∧ dt > 0 ∧ dims.x > 0 ∧ dims.y > 0 ∧ dims.z > 0) &&
  unit s a && unit s b &&
  near s2 (sub (mul mass (sub b.velocity a.velocity)) (mul (1000*dt) force)) &&
  near (factor*s2) (sub (sub (angular shape dims mass b) (angular shape dims mass a))
    (mul factor (add (mul (1000*dt) moment) (mul s reaction))))

end Carrier
