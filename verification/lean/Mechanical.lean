-- Independent reconstruction in kg mm²/s², with binary inputs scaled by s.
namespace Mechanical
open Contact Balance

structure Reading where
  rigid : Int
  fiber : Int
  spring : Int
  restoring : Int
  gravity : Int

def sq (v : Vec) := dot v v

structure Part where
  shape : Nat
  dims : Vec
  center : Vec
  xyz : Vec
  w : Int
  mass : Int
  densityScale : Int

structure Assembly where
  center : Vec
  x : Vec
  y : Vec
  z : Vec
  parts : List Part

-- Twelve times volume, denominator s^4. Dimensions are full lengths.
def volume (s pi : Int) (p : Part) :=
  let d := max p.dims.x p.dims.y
  if p.shape = 0 then 12*s*p.dims.x*p.dims.y*p.dims.z
  else if p.shape = 1 then 2*pi*(max d p.dims.z)^3
  else 3*pi*d*d*p.dims.z

-- Integer comparison with absolute and relative allowances of 10^-12.
def within (unit : Int) (a b : Vec) : Bool :=
  decide (sq (sub a b) * 10^24 ≤ unit^2 + sq b)

-- In a common exact coordinate system, splitting each part's velocity
-- into translation and rotation introduces one mixed term. Its sum is
-- zero when offsets are measured from the center of mass.
def firstMoment (parts : List (Int × Vec)) : Vec :=
  parts.foldr (fun p r => add (mul p.1 p.2) r) ⟨0,0,0⟩

theorem parallelAxis (v w : Vec) (parts : List (Int × Vec))
    (centered : firstMoment parts = ⟨0,0,0⟩) :
    (parts.map (fun p => p.1 * sq (add v (cross w p.2)))).sum =
    (parts.map Prod.fst).sum * sq v +
    (parts.map (fun p => p.1 * dot w (cross p.2 (cross w p.2)))).sum := by
  have expand (ps : List (Int × Vec)) :
      (ps.map (fun p => p.1 * sq (add v (cross w p.2)))).sum =
      (ps.map Prod.fst).sum * sq v +
      (ps.map (fun p => p.1 * dot w (cross p.2 (cross w p.2)))).sum +
      2 * dot v (cross w (firstMoment ps)) := by
    induction ps with
    | nil => simp [firstMoment, dot, cross]
    | cons p tail ih =>
      have step : firstMoment (p :: tail) = add (mul p.1 p.2) (firstMoment tail) := rfl
      simp only [List.map_cons, List.sum_cons, step, ih]
      unfold sq add mul cross dot
      simp only
      grind
  rw [expand, centered]
  simp [dot, cross]

-- Apply the parallel-axis theorem to a basis vector. The result is
-- 240*s^6 times one inertia column per unit mass in root axes.
def column (s : Int) (center e : Vec) (p : Part) : Vec :=
  let r := sub p.center center
  let arm := cross r (cross e r)
  let intrinsic := Carrier.angular p.shape p.dims 1 ⟨⟨0,0,0⟩,e,p.xyz,p.w⟩
  add intrinsic (mul (240*s^4) arm)

-- Check symmetry and all three leading principal minors exactly,
-- independently of the per-column tolerance (Sylvester's criterion).
abbrev symmetric (a : Assembly) : Prop :=
  a.x.y = a.y.x ∧ a.x.z = a.z.x ∧ a.y.z = a.z.y

def validTensor (a : Assembly) : Bool :=
  decide (symmetric a ∧
    a.x.x > 0 ∧ a.x.x*a.y.y > a.x.y*a.y.x ∧ dot a.x (cross a.y a.z) > 0)

def validAssembly (s pi mass : Int) (a : Assembly) : Bool :=
  -- Relative density and volume share a common integer scale across parts.
  let weight := fun p : Part => p.densityScale * volume s pi p
  let total := a.parts.foldl (fun t p => t + weight p) 0
  let weighted := fun f : Part → Vec =>
    a.parts.foldl (fun v p => add v (mul (weight p) (f p))) (⟨0,0,0⟩ : Vec)
  let check := fun (e c : Vec) =>
    let k := 240*s^6*total
    within (s*k) (mul k c) (mul mass (weighted (column s a.center e)))
  validTensor a && decide (total > 0) &&
    a.parts.all (fun p =>
      decide (p.shape ≤ 2 ∧ p.dims.x > 0 ∧ p.dims.y > 0 ∧ p.dims.z > 0 ∧ p.mass > 0 ∧ p.densityScale > 0 ∧
        (p.mass*total - mass*weight p).natAbs * 10^12 ≤ (mass*weight p).natAbs) &&
      Carrier.unitRotation s p.xyz p.w) &&
    within (s*total) (mul total a.center) (weighted Part.center) &&
    check ⟨1,0,0⟩ a.x && check ⟨0,1,0⟩ a.y && check ⟨0,0,1⟩ a.z

-- Same denominator as Carrier.angular. Use the validated columns for
-- both the kinetic energy and each spring momentum observation.
def angular (s : Int) (shape : Nat) (dims : Vec) (mass : Int)
    (assembly : Option Assembly) (m : Carrier.Motion) : Vec :=
  match assembly with
  | none => Carrier.angular shape dims mass m
  | some a =>
    let w := Carrier.rotate (mul (-1) m.xyz) m.w m.spin
    let l := add (mul w.x a.x) (add (mul w.y a.y) (mul w.z a.z))
    mul (240*s*s) (Carrier.rotate m.xyz m.w l)

structure Solid where
  mass : Int
  shape : Nat
  dims : Vec
  center : Vec
  motion : Carrier.Motion
  assembly : Option Assembly

structure Node where
  pos : Vec
  prev : Vec
  target : Vec

structure Layer where
  mass : Int
  frequency : Int
  nodes : List Node
  bendFrequency : Int
  fractions : List Int

-- Numerator over 480*s^9. Carrier.angular has denominator 240*s^8.
def kinetic (s : Int) (b : Solid) :=
  240*s^6*b.mass*sq b.motion.velocity +
    dot b.motion.spin (angular s b.shape b.dims b.mass b.assembly b.motion)

-- Compare reported joules against num/den in kg mm²/s² within 1 fJ.
def agrees (s reported num den : Int) : Bool :=
  decide ((reported*1000000*den - num*s).natAbs * 1000000000 ≤ (den*s).natAbs)

structure Anchor where
  center : Vec
  xyz : Vec
  w : Int
  offset : Vec

structure Spring where
  a : Anchor
  b : Anchor
  rest : Int
  stiffness : Int
  tensionOnly : Bool

-- Match the solver's q v q* rotation plus the small unit-norm correction.
-- The world point has denominator s^3.
def worldPoint (s : Int) (a : Anchor) : Vec :=
  let residual := s*s - sq a.xyz - a.w*a.w
  add (mul (s*s) a.center) (add (Carrier.rotate a.xyz a.w a.offset) (mul residual a.offset))

def unitAnchor (s : Int) (a : Anchor) : Bool :=
  Carrier.unitRotation s a.xyz a.w

-- Bounded Newton iteration proposes an integer square root. The
-- acceptance check below separately verifies both squared endpoints.
def refineRoot (n x : Nat) : Nat → Nat
  | 0 => x
  | k+1 =>
    let y := (x + n / x) / 2
    if x ≤ y then x else refineRoot n y k

-- For rational distances within the bracket, both compression and
-- extension stay in the stated envelope, even when it crosses rest.
def positive (x : Rat) := if x < 0 then 0 else x

theorem side (lo x hi : Rat) (l : lo ≤ x) (h : x ≤ hi) :
    positive lo * positive lo ≤ positive x * positive x ∧
    positive x * positive x ≤ positive hi * positive hi := by
  have mono (a b : Rat) (ab : a ≤ b) :
      positive a * positive a ≤ positive b * positive b := by
    have sum : 0 ≤ positive b + positive a := by unfold positive; split <;> split <;> grind
    have diff : 0 ≤ positive b - positive a := by unfold positive; split <;> split <;> grind
    have := Rat.mul_nonneg sum diff
    grind
  exact ⟨mono lo x l, mono x hi h⟩

theorem springEnvelope (lo x hi rest k : Rat) (tensionOnly : Bool)
    (l : lo ≤ x) (h : x ≤ hi) (stiff : 0 ≤ k) :
    let sq := fun y : Rat => positive y * positive y
    let push := fun y : Rat => if tensionOnly then 0 else sq (rest-y)
    let energy := if tensionOnly then k * sq (x-rest) else k * ((x-rest)*(x-rest))
    k*(sq (lo-rest)+push hi) ≤ energy ∧ energy ≤ k*(sq (hi-rest)+push lo) := by
  have a := side (lo-rest) (x-rest) (hi-rest) (by grind) (by grind)
  have b := side (rest-hi) (rest-x) (rest-lo) (by grind) (by grind)
  have pair : positive (x-rest) * positive (x-rest) + positive (rest-x) * positive (rest-x) =
      (x-rest)*(x-rest) := by unfold positive; split <;> split <;> grind
  cases tensionOnly <;> simp only [Bool.false_eq_true, ↓reduceIte] <;>
    constructor <;> apply Rat.mul_le_mul_of_nonneg_left _ stiff <;> grind

structure Bounds where
  valid : Bool
  lower : Int
  upper : Int

-- Energy in kg mm²/s² with denominator 2*s^7. At rest the interval
-- may straddle zero, so bound squared stretch on each side separately.
def springBounds (s : Int) (link : Spring) : Bounds :=
  let d := sq (sub (worldPoint s link.a) (worldPoint s link.b))
  let n := d.natAbs
  let lo : Int := refineRoot n (2^(n.log2/2+1)) 20
  let hi := if lo*lo = d then lo else lo+1
  let rest := link.rest*s*s
  let pullMin := max 0 (lo-rest)
  let pullMax := max 0 (hi-rest)
  let pushMin := if link.tensionOnly then 0 else max 0 (rest-hi)
  let pushMax := if link.tensionOnly then 0 else max 0 (rest-lo)
  let ok := unitAnchor s link.a && unitAnchor s link.b &&
    decide (0 ≤ link.rest ∧ 0 < link.stiffness ∧ lo*lo ≤ d ∧ d ≤ hi*hi)
  ⟨ok, link.stiffness*(pullMin^2 + pushMin^2), link.stiffness*(pullMax^2 + pushMax^2)⟩

def springCheck (s reported : Int) (links : List Spring) : Bool :=
  let bounds := links.foldl (fun (acc : Bounds) link =>
    let b := springBounds s link
    ⟨acc.valid && b.valid, acc.lower+b.lower, acc.upper+b.upper⟩) ⟨true,0,0⟩
  bounds.valid && agrees s reported bounds.lower (2*s^7) &&
    agrees s reported bounds.upper (2*s^7)

-- Joint and tip displacements have scale s. Each fraction is the
-- reported lower link length divided by total rest length, also scaled.
def bendSum (s : Int) : List Node → List Int → Int
  | j :: t :: ns, f :: fs =>
    sq (sub (mul s (sub j.pos j.target)) (mul f (sub t.pos t.target))) + bendSum s ns fs
  | _, _ => 0

def validBend (s : Int) (l : Layer) : Bool :=
  if l.bendFrequency = 0 then l.fractions.isEmpty
  else decide (0 < l.bendFrequency ∧ 2*l.fractions.length = l.nodes.length) &&
    l.fractions.all (fun f => decide (0 ≤ f ∧ f ≤ s))

-- Require the exact binary64 representation of π used by the integrator.
def accepts (s dt pi : Int) (g : Vec) (bodies : List Solid) (layers : List Layer)
    (links : List Spring) (r : Reading) : Bool :=
  let rigid := bodies.foldl (fun k b => k + kinetic s b) 0
  let travel := layers.foldl (fun k l => k + l.mass *
    l.nodes.foldl (fun a n => a + sq (sub n.pos n.prev)) 0) 0
  let stretch := layers.foldl (fun k l => k + l.mass*l.frequency^2 *
    l.nodes.foldl (fun a n => a + sq (sub n.pos n.target)) 0) 0
  let bending := layers.foldl (fun k l => k + l.mass*l.bendFrequency^2 *
    bendSum s l.nodes l.fractions) 0
  let potential := bodies.foldl (fun u b => u - b.mass * dot g b.center) 0
  let gravity := layers.foldl (fun u l => u - l.mass *
    l.nodes.foldl (fun a n => a + dot g n.pos) 0) potential
  decide (s > 0 ∧ dt > 0 ∧ pi*281474976710656 = 884279719003555*s) &&
  (if links.isEmpty then decide (r.spring = 0) else springCheck s r.spring links) &&
  bodies.all (fun b => decide (b.mass > 0 ∧ b.shape ≤ 2 ∧ b.dims.x > 0 ∧
    b.dims.y > 0 ∧ b.dims.z > 0) && Carrier.unit s b.motion &&
    (match b.assembly with | none => true | some a => validAssembly s pi b.mass a)) &&
  layers.all (fun l => decide (l.mass > 0 ∧ l.frequency ≥ 0) && validBend s l) &&
  agrees s r.rigid rigid (480*s^9) &&
  agrees s r.fiber travel (2*s*dt^2) &&
  agrees s r.restoring (2*pi^2*(s^2*stretch+bending)) (s^9) &&
  agrees s r.gravity gravity (s^3)

-- Spring step on one axis, with closing velocity positive.
-- The velocity is the prediction after all coupled spring impulses,
-- before collision response. All three terms below have scale s^4.
def impulse (s dt cutoff k damping rest separation closing j : Int)
    (cable point symplectic : Bool) : Bool :=
  let elastic := dt*k*(separation-rest)*s
  let drag := dt*(damping*s+(if symplectic then 0 else dt*k))*closing
  let trial := elastic-drag
  let expected := if cable then max 0 trial else trial
  let valid := decide (s > 0 ∧ dt > 0 ∧ cutoff > 0 ∧ k > 0 ∧ damping ≥ 0 ∧ rest ≥ 0)
  let inactive := !point && (decide (separation < cutoff) || (cable && decide (separation < rest)))
  valid && (if inactive then decide (j = 0 ∧ closing = 0)
    else (!cable || decide (j ≥ 0)) &&
      decide ((j*s^3-expected).natAbs * 10000000000 ≤
        100*(s^4).natAbs + elastic.natAbs + drag.natAbs))

-- One isolated bilateral axis, with backward Euler velocity and drift.
-- x is the initial extension and u the final closing speed. This
-- identity separates viscous loss from the two integration losses.
theorem springLoss (m k c dt x v u j : Rat)
    (velocity : m*(u-v) = j)
    (law : j = dt*k*x - dt*(c+dt*k)*u) :
    m*v*v + k*x*x - (m*u*u + k*(x-dt*u)*(x-dt*u)) =
      m*(u-v)*(u-v) + k*(dt*u)*(dt*u) + 2*c*dt*u*u := by
  have link : m*(u-v)*u = (dt*k*x - dt*(c+dt*k)*u)*u := by rw [velocity,law]
  grind

-- For the undamped kick followed by drift, twice the modified energy
-- is invariant. This is an isolated axis in exact arithmetic.
theorem symplecticInvariant (m k dt x v u : Rat)
    (kick : m*(u-v) = dt*k*x) :
    m*u*u + k*(x-dt*u)*(x-dt*u) + dt*k*(x-dt*u)*u =
      m*v*v + k*x*x + dt*k*x*v := by
  have work : m*(u-v)*(u+v) = dt*k*x*(u+v) := by rw [kick]
  grind

-- The rank-one correction solves the coupled implicit equations on
-- each axis before length projection. a = 1 + h²ω², b = h²ω_b².
theorem bendSolve (a b r j t d : Rat)
    (correction : (a + b*(1+r*r))*d = b*(j-r*t)) :
    a*(j-d) + b*((j-d)-r*(t+r*d)) = a*j ∧
    a*(t+r*d) - r*b*((j-d)-r*(t+r*d)) = a*t := by
  have scaled : r*((a + b*(1+r*r))*d) = r*(b*(j-r*t)) := by rw [correction]
  grind

-- The joint and tip length corrections cancel both first-order
-- residuals. c is the dot product of the link directions.
theorem linkProjection (c first second u v : Rat)
    (tip : (2-c*c)*v = second+c*first)
    (joint : u = first+c*v) :
    first-u+c*v = 0 ∧ second+c*u-2*v = 0 := by
  rw [joint]
  grind

-- The signed clearance from a supporting plane is affine along a
-- linearly tapered link. Nonnegative endpoint gaps cover its interior.
theorem taperedPlane (a b radius endRadius t : Rat)
    (joint : radius ≤ a) (tip : endRadius ≤ b) (low : 0 ≤ t) (high : t ≤ 1) :
    (1-t)*radius + t*endRadius ≤ (1-t)*a + t*b := by
  have first := Rat.mul_nonneg (show 0 ≤ 1-t by grind) (show 0 ≤ a-radius by grind)
  have second := Rat.mul_nonneg low (show 0 ≤ b-endRadius by grind)
  grind

-- Frictionless normal impulse with the two mobile weights p and q.
-- w includes the remaining rigid response in node mass units.
theorem strandImpact (p q w v j : Rat)
    (law : (p*p+q*q+w)*j = -v) :
    v+p*(p*j)+q*(q*j)+w*j = 0 ∧
    2*v*j+(p*p+q*q+w)*j*j = v*j := by
  have work : (p*p+q*q+w)*j*j = -v*j := by rw [law]
  grind

end Mechanical
