-- Loaded after Contact, Balance, Carrier and SupportEvidence.
namespace SupportMotion
open Contact Balance

structure Pose where
  xyz : Vec
  w : Int

structure Rotor extends Pose where
  before : Pose
  after : Pose
  x : Vec
  y : Vec
  z : Vec
  incoming : Vec
  outgoing : Vec

structure Load where
  mass : Int
  before : Vec
  center : Vec
  after : Vec
  rotor : Option Rotor

def tensor (r : Rotor) (v : Vec) : Vec :=
  add (mul v.x r.x) (add (mul v.y r.y) (mul v.z r.z))

-- Rotation with the same unit-length correction as the world pose sampler.
def rotate (s : Int) (q : Vec) (w : Int) (v : Vec) : Vec :=
  add (Carrier.rotate q w v) (mul (s*s-dot q q-w*w) v)

-- Fixed-point Horner evaluation of cos(x) and sinc(x), scaled by u.
-- z/u² is the squared half-angle. offset 0 uses (2k)! and 1 uses (2k+1)!.
def series (u z offset : Int) : Nat → Int → Int
  | 0, acc => acc
  | k+1, acc =>
    let n := 2 * (Int.ofNat k + 1) + offset
    series u z offset k (u - (z * acc) / (u*u*n*(n-1)))

-- Compare exp(dt*omega/2) with end * conjugate(start), modulo sign.
-- The angle cap prevents adding whole turns. The scalar guard excludes
-- ambiguous half turns. Both comparisons operate in world coordinates.
def arc (s dt : Int) (a b : Pose) (rate : Vec) : Bool :=
  let u := 2*s*s
  let v := mul dt rate
  let z := dot v v
  let w := a.w*b.w + dot a.xyz b.xyz
  let q := add (sub (mul a.w b.xyz) (mul b.w a.xyz)) (cross a.xyz b.xyz)
  let sign : Int := if w < 0 then -2 else 2
  let close := fun err : Int => decide (err.natAbs * 10^11 ≤ (u*u).natAbs)
  decide (s > 0 ∧ dt > 0) &&
    Carrier.unitRotation s a.xyz a.w && Carrier.unitRotation s b.xyz b.w &&
    decide (w.natAbs * 20000000 > (s*s).natAbs ∧ z*10^12 ≤ 2467401100273*u*u) &&
    close (u * (series u z 0 10 u - sign*w)) &&
    (let err := sub (mul (series u z 1 10 u) v) (mul (sign*u) q)
     close err.x && close err.y && close err.z)

-- World torque in N mm over 1000*s^9*(l+r)^2. Time differences l,r
-- and measured world spin rates are scaled by s.
def spin (s l r : Int) (b : Rotor) : Vec :=
  let localVec := rotate s (mul (-1) b.xyz) b.w
  let omega := localVec (add (mul r b.incoming) (mul l b.outgoing))
  let alpha := localVec (mul 2 (sub b.outgoing b.incoming))
  let torque := add (mul (s^4*(l+r)) (tensor b alpha)) (cross omega (tensor b omega))
  rotate s b.xyz b.w torque

-- Absolute plus relative tolerance of 10^-8 per component.
def agrees (unit : Int) (actual expected : Vec) : Bool :=
  let ok := fun a b : Int => (a-b).natAbs*10^8 ≤ unit.natAbs + b.natAbs
  decide (ok actual.x expected.x ∧ ok actual.y expected.y ∧ ok actual.z expected.z)

open SupportEvidence

def side (p q t : Point) : Int :=
  (q.x-p.x)*(t.y-p.y) - (q.y-p.y)*(t.x-p.x)

-- A supporting line separates the reported pressure from every
-- possible convex combination of the supplied vertices.
def outside (w : Demand) (edge : List Point) : Bool :=
  match edge with
  | [p,q] => valid w && decide (p ∈ w.hull ∧ q ∈ w.hull ∧ side p q w.center < 0) &&
      w.hull.all (fun t => decide (side p q t ≥ 0))
  | _ => false

-- Each compressive contact on the plane contributes a nonnegative
-- moment along the directed edge, independent of horizontal friction.
def edgeMoment (p q : Point) (moment : Vec) : Int :=
  (q.x-p.x)*moment.x + (q.y-p.y)*moment.y

theorem contactMoment (p q t : Point) (f : Vec) :
    edgeMoment p q (cross ⟨t.x-p.x,t.y-p.y,0⟩ f) = side p q t * f.z := by
  dsimp [edgeMoment, cross, side]
  grind

theorem compressiveMoment (p q : Point) (cs : List (Point × Vec))
    (supported : ∀ c ∈ cs, 0 ≤ side p q c.1 ∧ 0 ≤ c.2.z) :
    0 ≤ (cs.map (fun c => edgeMoment p q (cross ⟨c.1.x-p.x,c.1.y-p.y,0⟩ c.2))).sum := by
  induction cs with
  | nil => simp
  | cons c cs ih =>
    have head := supported c (by simp)
    simp only [List.map_cons, List.sum_cons, contactMoment p q c.1 c.2]
    exact Int.add_nonneg (Int.mul_nonneg head.1 head.2) (ih (fun x h => supported x (by simp [h])))

-- Shift the reconstructed moment from the reported center to the
-- witness edge. Clear both denominators before checking the strict sign.
def overturns (edge : List Point) (pressure net moment torque : Vec)
    (momentUnit spinUnit : Int) : Bool :=
  match edge with
  | [] => true
  | [p,q] =>
    let shift : Vec := ⟨pressure.x-p.x,pressure.y-p.y,0⟩
    let aboutEdge := add moment (cross shift net)
    let exactMoment := add (mul spinUnit aboutEdge) (mul momentUnit torque)
    decide (net.z > 0 ∧ edgeMoment p q exactMoment < 0)
  | _ => false

-- A set of unilateral contacts cannot supply a downward resultant.
-- Zero total normal force requires every contact to be unloaded.
theorem unilateral (ns : List Int) (h : ∀ n ∈ ns, 0 ≤ n) :
    0 ≤ ns.sum ∧ (ns.sum = 0 → ∀ n ∈ ns, n = 0) := by
  induction ns with
  | nil => simp
  | cons n ns ih =>
    have head := h n (by simp)
    have rest := ih (fun x hx => h x (by simp [hx]))
    rw [List.sum_cons]
    refine ⟨Int.add_nonneg head rest.1, ?_⟩
    intro eq x hx
    rcases List.mem_cons.mp hx with he | ht
    · have := rest.1
      omega
    · have := rest.1
      exact rest.2 (by omega) x ht

-- All reactions use the same nonuniform acceleration and spin checks.
-- Compare the sign separately so component tolerance cannot turn a
-- positive reaction into an unloaded or tensile one (or vice versa).
private def check (s : Int) (required momentAtPoint : Vec) (point : Point)
    (t0 t1 t2 plane : Int) (gravity intrinsic : Vec) (loads : List Load)
    (edge : List Point) : Bool :=
  let l := t1-t0
  let r := t2-t1
  let d := l*r*(l+r)
  let forceUnit := 1000*s*s*d
  let spinUnit := 1000*s^9*(l+r)^2
  let zero : Vec := ⟨0,0,0⟩
  let pressure : Vec := ⟨point.x,point.y,plane⟩
  let force := fun b : Load =>
    let delta := sub (mul l (sub b.after b.center)) (mul r (sub b.center b.before))
    mul b.mass (sub (mul (2*s*s) delta) (mul d gravity))
  let net := loads.foldl (fun f b => add f (force b)) zero
  let moment := loads.foldl (fun m b => add m (cross (sub b.center pressure) (force b))) zero
  let rotations := loads.filterMap Load.rotor
  let torque := rotations.foldl (fun m b => add m (spin s l r b)) zero
  decide (s > 0 ∧ l > 0 ∧ r > 0 ∧ loads.length > 0 ∧ net.z.sign = required.z.sign) &&
    loads.all (fun b => decide (b.mass > 0)) &&
    rotations.all (fun b => arc s l b.before b.toPose b.incoming &&
      arc s r b.toPose b.after b.outgoing) &&
    overturns edge pressure net moment torque (forceUnit*s) spinUnit &&
    agrees spinUnit torque (mul (1000*s^8*(l+r)^2) intrinsic) &&
    agrees forceUnit net (mul (1000*s*d) required) &&
    agrees (forceUnit*s) (add moment (mul forceUnit intrinsic)) (mul forceUnit momentAtPoint)

-- A pressure center has no residual horizontal moment.
def accepts (w : Demand) (t0 t1 t2 plane : Int)
    (gravity intrinsic : Vec) (loads : List Load) (edge : List Point) : Bool :=
  decide (w.normal > 0) &&
    check w.s ⟨w.shear.x,w.shear.y,w.normal⟩ ⟨0,0,w.yaw⟩ w.center
      t0 t1 t2 plane gravity intrinsic loads edge

-- No pressure center exists for the support audit when the normal is
-- nonpositive. Use the first mass projected onto the plane as reference.
def noCompression (s : Int) (required momentAtReference : Vec) (t0 t1 t2 plane : Int)
    (gravity intrinsic : Vec) (loads : List Load) : Bool :=
  match loads with
  | [] => false
  | first :: _ =>
    decide (required.z ≤ 0) &&
      check s required momentAtReference ⟨first.center.x,first.center.y⟩
        t0 t1 t2 plane gravity intrinsic loads []

end SupportMotion
