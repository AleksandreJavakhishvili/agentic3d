-- Included after Contact.lean. Positions and radii are binary64 values
-- converted to integers over a common denominator s.
namespace Fiber
open Contact

structure Ball where
  p : Vec
  r : Int

structure Link where
  a : Ball
  b : Ball

def relative (p c : Vec) : Vec := ⟨p.x-c.x,p.y-c.y,p.z-c.z⟩

def blend (l h : Int) (p q : Vec) : Vec :=
  ⟨l*p.x+h*q.x,l*p.y+h*q.y,l*p.z+h*q.z⟩

-- The fourth coordinate is combined radius minus 10^-8 mm.
-- Absolute scale at a time sample is s*s*10^8.
def atTime (s t r : Int) (p q : Vec) : Ball :=
  let k := 100000000
  ⟨blend ((s-t)*k) (t*k) p q, (r*k-s)*s⟩

def product (a b : Ball) : Int := dot a.p b.p - a.r*b.r

-- Along the link the polarized gap is a quadratic in u with
-- coefficients f, g, h multiplying (1-u)^2, u(1-u), u^2.
def clearLink (x y : Link) : Bool :=
  let f := product x.a y.a
  let g := product x.a y.b + product x.b y.a
  let h := product x.b y.b
  decide (0 ≤ f ∧ 0 ≤ h ∧ (0 ≤ g ∨ g*g ≤ 4*f*h))

def inside (s t : Int) (x : Link) : Bool :=
  let p : Ball := ⟨blend (s-t) t x.a.p x.b.p, (s-t)*x.a.r+t*x.b.r⟩
  decide (product p p < 0)

-- For any fixed u the gap in time is another quadratic. Once both
-- endpoints are clear, a nonnegative mixed coefficient proves the span.
-- Return none on exhaustion. An inconclusive bound is not a collision.
def span (path : Int → Link) : Nat → Int → Int → Option Bool
  | fuel, lo, hi =>
    if clearLink (path lo) (path hi) then some true
    else match fuel with
    | 0 => none
    | n+1 =>
      let mid := (lo+hi)/2
      if !(clearLink (path mid) (path mid)) then some false
      else match span path n lo mid with
      | some true => span path n mid hi
      | result => result

def verify (hit : Bool) (s radius ra rb lo hi u : Int)
    (a b c d e f : Vec) : Option Bool :=
  let path := fun t => Link.mk
    (atTime s t (radius+ra) (relative a c) (relative d f))
    (atTime s t (radius+rb) (relative b c) (relative e f))
  if !(decide (0 < s ∧ 0 ≤ ra ∧ 0 ≤ rb ∧ s < radius*100000000 ∧ 0 ≤ lo ∧ lo ≤ s))
    then some false
  else if hit && !(decide (lo < hi ∧ hi ≤ s ∧ (hi-lo)*16777216 ≤ s ∧ 0 ≤ u ∧ u ≤ s)
      && inside s u (path hi)) then some false
  else if !hit && lo != s then some false
  else if !(clearLink (path 0) (path 0) && clearLink (path lo) (path lo)) then some false
  else span path 8 0 lo

end Fiber
