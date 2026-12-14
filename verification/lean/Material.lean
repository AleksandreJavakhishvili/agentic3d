-- Load after Contact and RigidReading. No floating-point evaluation.
namespace Material

structure Properties where
  friction : Int
  restitution : Int
  curve : List (Int × Int)

-- The input sample and knot values have scale s. The normal speed
-- obtained from the dot product has scale s². Return (numerator,
-- positive denominator) for a coefficient scaled by s.
def interpolate (s speed : Int) (left : Int × Int) : List (Int × Int) → Int × Int
  | [] => (left.2, 1)
  | right :: rest =>
    if speed ≤ s * right.1 then
      ((s * right.1 - speed) * left.2 + (speed - s * left.1) * right.2,
        s * (right.1 - left.1))
    else interpolate s speed right rest

def evaluate (s speed : Int) (p : Properties) : Int × Int :=
  match p.curve with
  | [] => (p.restitution, 1)
  | first :: rest =>
    if speed ≤ s * first.1 then (first.2, 1)
    else interpolate s speed first rest

def valid (s : Int) (p : Properties) : Bool :=
  decide (0 ≤ p.friction ∧ 0 ≤ p.restitution ∧ p.restitution ≤ s) &&
  p.curve.all (fun k => decide (0 ≤ k.1 ∧ 0 ≤ k.2 ∧ k.2 ≤ s)) &&
  (p.curve.zip p.curve.tail).all (fun k => decide (k.1.1 < k.2.1))

def pair (s speed : Int) (a b : Properties) : Int × Int :=
  let x := evaluate s speed a
  let y := evaluate s speed b
  (x.1*y.2 + y.1*x.2, 2*(x.2*y.2))

def accepts (r : RigidReading) (a b : Properties) : Bool :=
  let s := r.s
  let speed := max 0 (-(Contact.dot r.initial r.normal))
  let q := pair s speed a b
  let residual := r.restitution*q.2 - q.1
  valid s a && valid s b &&
  decide (0 < s ∧ 0 < q.2 ∧
    residual.natAbs * 1000000000000 ≤ (s*q.2).natAbs ∧
    (2*r.mu - a.friction - b.friction).natAbs * 1000000000000 ≤
      (2*s + a.friction + b.friction).natAbs)

end Material
