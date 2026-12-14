-- Included after Contact and Fiber. Candidate planes come from the
-- caller. All geometric inequalities are checked here on integer data.
namespace FiberSolid
open Contact Fiber

structure Slab where
  stop : Int
  normal : Vec

def cross (a b : Vec) : Vec :=
  ⟨a.y*b.z-a.z*b.y, a.z*b.x-a.x*b.z, a.x*b.y-a.y*b.x⟩

-- Inverse rotation by the normalized quaternion (q,w). Keep the
-- denominator w² + q·q in the length scale to avoid rounding.
def rotate (q : Vec) (w : Int) (p : Vec) : Vec :=
  blend 1 (-2*w) (blend (w*w-dot q q) (2*dot q p) p q) (cross q p)

def sq (a : Int) := a*a
def mag (a : Int) := max a (-a)

-- x ≥ sqrt(a) + r sqrt(n), where a ≥ 0 and n > 0. The adjusted
-- tip radius can be negative. Isolate radicals before squaring.
def enough (x a r n : Int) : Bool :=
  let b := sq r * n
  if r ≥ 0 then
    let d := sq x-a-b
    decide (0 ≤ x ∧ 0 ≤ d ∧ 4*a*b ≤ sq d)
  else if x ≥ 0 then
    let d := a-sq x-b
    decide (d ≤ 0 ∨ sq d ≤ 4*sq x*b)
  else
    let d := b-sq x-a
    decide (0 ≤ d ∧ 4*sq x*a ≤ sq d)

def separates (cylinder : Bool) (h n : Vec) (p : Ball) : Bool :=
  let base := dot n p.p - h.z * mag n.z
  let x := if cylinder then base else base - h.x*mag n.x - h.y*mag n.y
  let a := if cylinder then sq (max h.x h.y) * (sq n.x + sq n.y) else 0
  decide (0 < dot n n) && enough x a p.r (dot n n)

-- Distances to the faces of the axis-aligned solid in its local frame.
-- For a cylinder outside the rim compare the squared radial gap plus
-- squared cap gap with r². A negative radius requires strict interior.
def penetrates (cylinder : Bool) (h : Vec) (p : Ball) : Bool :=
  let z := mag p.p.z-h.z
  let r := p.r
  if cylinder then
    let a := max h.x h.y
    let b := sq p.p.x + sq p.p.y
    if r ≤ 0 then decide (z < r ∧ 0 < a+r ∧ b < sq (a+r))
    else if b ≤ sq a then decide (z < r)
    else
      let d := b + sq a + sq (max z 0) - sq r
      decide (d < 0 ∨ sq d < 4*sq a*b)
  else
    let x := mag p.p.x-h.x
    let y := mag p.p.y-h.y
    if r ≤ 0 then decide (x < r ∧ y < r ∧ z < r)
    else decide (sq (max x 0) + sq (max y 0) + sq (max z 0) < sq r)

def witness (cylinder : Bool) (h : Vec) (s u : Int) (l : Link) : Bool :=
  penetrates cylinder (blend s 0 h h)
    ⟨blend (s-u) u l.a.p l.b.p, (s-u)*l.a.r + u*l.b.r⟩

-- Each plane covers both link endpoints at both ends of the time
-- interval. Linear interpolation in each parameter covers the patch.
def cover (path : Int → Link) (cylinder : Bool) (h : Vec) (stop : Int) :
    Int → List Slab → Bool
  | t, [] => t == stop
  | t, slab :: rest =>
    let valid := fun v => separates cylinder h slab.normal (path v).a &&
      separates cylinder h slab.normal (path v).b
    decide (t ≤ slab.stop ∧ slab.stop ≤ stop) && valid t && valid slab.stop &&
      cover path cylinder h stop slab.stop rest

def verify (hit cylinder : Bool) (s ra rb lo hi u w : Int)
    (q half a b c d e f : Vec) (slabs : List Slab) (time coord : Int) : Option Bool :=
  let den := dot q q + w*w
  let scale := s*100000000*den
  let h := blend scale 0 half half
  let ball := fun t r p v =>
    let sample := atTime s t r (relative p c) (relative v f)
    Ball.mk (rotate q w sample.p) (sample.r*den)
  let path := fun t => Link.mk (ball t ra a d) (ball t rb b e)
  if !(decide (0 < den ∧ 0 < s ∧ 0 < half.x ∧ 0 < half.y ∧ 0 < half.z ∧
      0 ≤ ra ∧ 0 ≤ rb ∧ 0 ≤ lo ∧ lo ≤ s)) then some false
  else if hit && !(decide (lo < hi ∧ hi ≤ s ∧ (hi-lo)*16777216 ≤ s ∧ 0 ≤ u ∧ u ≤ s)
      && witness cylinder h s u (path hi)) then some false
  else if !hit && lo != s then some false
  else if decide (0 ≤ time ∧ time ≤ lo ∧ 0 ≤ coord ∧ coord ≤ s) &&
      witness cylinder h s coord (path time) then some false
  else if !slabs.isEmpty && cover path cylinder h lo 0 slabs then some true
  else none

end FiberSolid
