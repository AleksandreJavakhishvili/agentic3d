-- Loaded after Contact.lean so both use the same world vector convention.
namespace Balance
open Contact

structure State where
  v : Vec
  w : Vec
  p : Vec
  l : Vec

structure Body where
  initial : State
  final : State

structure Load where
  arm : Vec
  impulse : Vec

def add (a b : Vec) : Vec := ⟨a.x+b.x,a.y+b.y,a.z+b.z⟩
def mul (k : Int) (a : Vec) : Vec := ⟨k*a.x,k*a.y,k*a.z⟩
def sub (a b : Vec) : Vec := add a (mul (-1) b)
def cross (a b : Vec) : Vec :=
  ⟨a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x⟩

def near (unit : Int) (a : Vec) : Bool :=
  decide (dot a a * 10000000000000000 ≤ unit*unit)

-- Linear momentum has scale s. Torque from arm cross impulse has scale s².
def balanced (s : Int) (b : Body) (loads : List Load) : Bool :=
  let zero : Vec := ⟨0,0,0⟩
  let impulse := loads.foldl (fun total r => add total r.impulse) zero
  let torque := loads.foldl (fun total r => add total (cross r.arm r.impulse)) zero
  near s (sub (sub b.final.p b.initial.p) impulse) &&
  near (s*s) (sub (mul s (sub b.final.l b.initial.l)) torque)

def atPoint (s : Int) (b : State) (arm : Vec) : Vec :=
  add (mul s b.v) (cross b.w arm)

def relative (s : Int) (a b : Body) (r t initial final : Vec) : Bool :=
  near (s*s) (sub (sub (atPoint s a.initial r) (atPoint s b.initial t)) (mul s initial)) &&
  near (s*s) (sub (sub (atPoint s a.final r) (atPoint s b.final t)) (mul s final))

def twiceK (b : State) : Int := dot b.v b.p + dot b.w b.l

-- World-space work at a point equals translation plus the moment
-- about the center acting on spin, including for a rotating support.
theorem pointWork (s : Int) (b : State) (arm impulse : Vec) :
    dot (atPoint s b arm) impulse =
      s * dot b.v impulse + dot b.w (cross arm impulse) := by
  unfold atPoint add mul dot cross
  simp only
  grind

-- For a fixed symmetric mass or inertia tensor M, the cross terms
-- v0·(M v1) and v1·(M v0) agree. This identity applies to each part.
theorem workChange (v0 v1 p0 p1 : Vec) (symmetry : dot v0 p1 = dot v1 p0) :
    dot v1 p1 - dot v0 p0 = dot (add v0 v1) (sub p1 p0) := by
  unfold sub add mul dot at *
  simp only at *
  grind

-- Each support term is its point velocity dotted with the impulse on
-- the dynamic body. Internal contact contributions must cancel or dissipate.
def passive (s : Int) (bodies : List Body) (work : List Int) : Bool :=
  let delta := bodies.foldl (fun sum b => sum + twiceK b.final - twiceK b.initial) 0
  decide ((s*delta - 2*work.sum)*100000000 ≤ 2*s*s*s)

end Balance
