import Std

-- All physical inputs have the same positive integer denominator s.
namespace SupportEvidence

structure Point where
  x : Int
  y : Int
  deriving DecidableEq

structure Demand where
  s : Int
  hull : List Point
  center : Point
  normal : Int
  shear : Point
  yaw : Int
  mu : Int

structure Contact where
  p : Point
  f : Point
  n : Int

structure Direction where
  a : Int
  b : Int
  c : Int
  d : Int
  e : Int

def sq (x : Int) := x*x

def valid (w : Demand) : Bool :=
  decide (w.s > 0 ∧ w.normal > 0 ∧ w.mu ≥ 0 ∧ w.hull.length ≥ 3)

def distanceSq (w : Demand) (p : Point) :=
  sq (p.x-w.center.x) + sq (p.y-w.center.y)

def radiusOK (w : Demand) (r : Int) : Bool :=
  let actual := w.hull.foldl (fun m p => max m (distanceSq w p)) 0
  decide (r > 0 ∧ (actual-sq r).natAbs * 10^12 ≤ actual.natAbs)

-- One part in 10^8 of each physical scale, including the lever arm
-- for moments. Cone checks allow 10^-12 relative squared-force rounding.
def near (error bound : Int) : Bool :=
  decide (error.natAbs * 10^8 ≤ bound.natAbs)

def balanced (w : Demand) (r : Int) (cs : List Contact) : Bool :=
  let total := fun f : Contact → Int => cs.foldl (fun v t => v + f t) 0
  let cap := w.mu*w.normal
  let x := fun t : Contact => t.p.x-w.center.x
  let y := fun t : Contact => t.p.y-w.center.y
  valid w && radiusOK w r && decide (0 < cs.length) &&
    cs.all (fun t => decide (t.n > 0 ∧
      (sq t.f.x + sq t.f.y)*sq w.s*10^12 ≤ sq (w.mu*t.n)*(10^12+1))) &&
    near (total Contact.n - w.normal) w.normal &&
    near ((total (fun t => t.f.x) - w.shear.x)*w.s) cap &&
    near ((total (fun t => t.f.y) - w.shear.y)*w.s) cap &&
    near (total (fun t => x t*t.n)) (r*w.normal) &&
    near (total (fun t => y t*t.n)) (r*w.normal) &&
    near ((total (fun t => x t*t.f.y - y t*t.f.x) - w.yaw*w.s)*w.s) (r*cap)

def feasible (w : Demand) (r : Int) (cs : List Contact) : Bool :=
  decide (cs.length ≤ 6) && cs.all (fun t => decide (t.p ∈ w.hull)) && balanced w r cs

structure LoadedPatch where
  points : List Point
  limit : Int
  contacts : List Contact

def shared (w : Demand) (r : Int) (ps : List LoadedPatch) : Bool :=
  ps.all (fun p =>
    let total := p.contacts.foldl (fun n t => n+t.n) 0
    decide (p.limit ≥ 0 ∧ total*10^12 ≤ p.limit*(10^12+1)) &&
    p.contacts.all (fun t => decide (t.p ∈ p.points))) &&
  balanced w r (ps.flatMap LoadedPatch.contacts)

structure BoundedPatch where
  points : List Point
  limit : Int
  lower : Int

-- Each patch's normalized score is at least lower. For any threshold h
-- and admissible force n, n*lower ≥ n*h - limit*max(0,h-lower).
-- Summing eliminates the unknown split since the n sum to w.normal.
def sharedExcluded (w : Demand) (r gap : Int) (d : Direction) (h : Int)
    (ps : List BoundedPatch) : Bool :=
  let target := (d.c*w.shear.x+d.d*w.shear.y)*r*w.s + d.e*w.yaw*sq w.s
  let lower := ps.foldl (fun acc p => if p.points.isEmpty then acc else acc - p.limit*max 0 (h-p.lower)) (h*w.normal)
  let supports := fun p : BoundedPatch =>
    decide (p.limit ≥ 0) && (p.limit == 0 || p.points.all (fun q =>
      let x := q.x-w.center.x
      let y := q.y-w.center.y
      let a := d.a*x+d.b*y-p.lower*r
      decide (a ≥ 0 ∧ sq a ≥ sq (d.c*r-d.e*y) + sq (d.d*r+d.e*x))))
  valid w && radiusOK w r && ps.all supports &&
    decide (gap > 0 ∧ w.mu > 0 ∧
      2*(lower*r*w.mu-target) > gap*r*w.normal*w.mu)

def excessive (w : Demand) : Bool :=
  valid w && decide ((sq w.shear.x + sq w.shear.y)*sq w.s > sq (w.mu*w.normal) ∨
    (w.mu = 0 ∧ w.yaw ≠ 0))

-- A face restriction is justified only if the pressure lies exactly
-- on a supporting segment and all other vertices lie strictly inside
-- its half-plane or between the same two endpoints.
def edgeOK (w : Demand) (p q : Point) : Bool :=
  let side := fun t : Point => (q.x-p.x)*(t.y-p.y) - (q.y-p.y)*(t.x-p.x)
  let between := fun t : Point => (t.x-p.x)*(t.x-q.x)+(t.y-p.y)*(t.y-q.y) ≤ 0
  decide (p ≠ q ∧ p ∈ w.hull ∧ q ∈ w.hull ∧ side w.center = 0 ∧ between w.center) &&
    w.hull.all (fun t => decide (side t > 0 ∨ (side t = 0 ∧ between t)))

-- Eliminate the square root by checking sign before squaring.
-- Require strict separation even after reserving half the reported gap.
def excluded (w : Demand) (r gap : Int) (d : Direction) (edge : List Point) : Bool :=
  let cap := w.normal*w.mu
  let target := (d.c*w.shear.x+d.d*w.shear.y)*r*w.s + d.e*w.yaw*sq w.s
  let separated := fun p : Point =>
    let x := p.x-w.center.x
    let y := p.y-w.center.y
    let slack := 2*((d.a*x+d.b*y)*cap-target) - gap*r*cap
    decide (slack > 0 ∧ sq slack > 4*sq cap*(sq (d.c*r-d.e*y) + sq (d.d*r+d.e*x)))
  valid w && radiusOK w r && decide (gap > 0 ∧ cap > 0) &&
    match edge with
    | [] => w.hull.all separated
    | [p,q] => edgeOK w p q && separated p && separated q
    | _ => false

end SupportEvidence
