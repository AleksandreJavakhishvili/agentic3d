-- Include after Joint. Coordinates and quaternions share binary scale s.
namespace Joint
open Contact Balance

structure Rotation where
  xyz : Vec
  w : Int

structure Mount where
  center : Vec
  pose : Rotation
  offset : Vec
  frame : Rotation

def compose (a b : Rotation) : Rotation :=
  ⟨add (cross a.xyz b.xyz) (add (mul a.w b.xyz) (mul b.w a.xyz)),
   a.w*b.w - dot a.xyz b.xyz⟩

def validMount (s : Int) (a : Mount) : Bool :=
  Carrier.unitRotation s a.pose.xyz a.pose.w &&
  Carrier.unitRotation s a.frame.xyz a.frame.w

-- Nested Taylor polynomials for sin(x)/x and cos(x), |x| ≤ π/2.
-- Keep s ≥ 2^64 throughout. Ten pairs give degrees 21 and 20.
private def series (s x parity : Int) : Int :=
  (List.range 10).reverse.foldl (fun acc i =>
    let k := 2 * (Int.ofNat i + 1) + parity
    s - (x*x*acc) / (s*s*k*(k-1))) s

-- The twist projection (w,x) must be parallel to the half-angle
-- direction. Opposite quaternion signs represent the same rotation.
private def twist (s angle : Int) (a b : Rotation) : Bool :=
  let q := compose ⟨mul (-1) a.xyz, a.w⟩ b
  let x := angle / 2
  let residual := q.xyz.x * series s x 0 - q.w * (x * series s x 1 / s)
  let norm := q.xyz.x*q.xyz.x + q.w*q.w
  decide (angle.natAbs * 1000000000000000 ≤ 3141592653589794*s ∧
    norm * 10^12 ≥ s^8 ∧ residual*residual*10^18 ≤ norm*s*s)

def mounted (s coordinate : Int) (r : Reaction) (a b : Mount) : Bool :=
  let qa := compose a.pose a.frame
  let qb := compose b.pose b.frame
  let axis := Carrier.rotate qa.xyz qa.w ⟨1,0,0⟩
  let ra := Carrier.rotate a.pose.xyz a.pose.w a.offset
  let rb := Carrier.rotate b.pose.xyz b.pose.w b.offset
  let toB := add (mul (s*s) (sub b.center a.center)) rb
  let travel := dot (sub toB ra) axis
  decide (s ≥ 2^64) && validMount s a && validMount s b &&
    near (s^4) (sub axis (mul (s^3) r.axis)) &&
    near (s^3) (sub rb (mul (s*s) r.armB)) &&
    near (s^3) (sub (if r.kind = 3 then toB else ra) (mul (s*s) r.armA)) &&
    (if r.kind = 3 then decide ((travel - coordinate*s^6).natAbs * 10^8 ≤ s^7)
     else if r.kind = 2 then twist s coordinate qa qb else true)
end Joint
