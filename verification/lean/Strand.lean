-- Included after Sweep.lean for the common vector and square lemmas.
namespace Sweep

-- A fixed pair of points on two moving tapered links has a constant
-- combined width and affine relative displacement over each substep.
theorem strandChord (x y : Vec) (r t : Rat) :
    let z : Vec := ⟨(1-t)*x.x+t*y.x,(1-t)*x.y+t*y.y,(1-t)*x.z+t*y.z⟩
    dot z z - r = (1-t)*(dot x x-r) + t*(dot y y-r) -
      t*(1-t)*dot (sub y x) (sub y x) := by
  dsimp [dot,sub]
  grind

-- a,b are nonnegative lower bounds on the square roots of the
-- endpoint gaps. The relative squared travel cannot exceed (a+b)^2.
theorem strandClear (f g a b d t : Rat)
    (left : a*a ≤ f) (right : b*b ≤ g) (travel : d ≤ (a+b)*(a+b))
    (start : 0 ≤ t) (finish : t ≤ 1) :
    0 ≤ (1-t)*f + t*g - t*(1-t)*d := by
  have rev : 0 ≤ 1-t := by grind
  have l := Rat.mul_nonneg rev (show 0 ≤ f-a*a by grind)
  have h := Rat.mul_nonneg start (show 0 ≤ g-b*b by grind)
  have bound := Rat.mul_nonneg (Rat.mul_nonneg start rev)
    (show 0 ≤ (a+b)*(a+b)-d by grind)
  have remainder := square ((1-t)*a-t*b)
  grind

-- For any time x in a normalized interval, each endpoint supplies
-- a lower bound on signed clearance through the travel bound.
theorem solidClear (left right travel x gap : Rat)
    (a : left-travel*x ≤ gap) (b : right-travel*(1-x) ≤ gap)
    (bound : travel ≤ left+right) : 0 ≤ gap := by grind

-- A separating plane remains valid until the gap can close.
theorem solidPlane (gap speed t duration : Rat) (rate : 0 ≤ speed)
    (bound : speed*duration ≤ gap) (time : t ≤ duration) :
    0 ≤ gap-speed*t := by
  have := Rat.mul_nonneg rate (show 0 ≤ duration-t by grind)
  grind

theorem solidCover (t width f b : Rat) (cover : width ≤ f+b) :
    t ≤ f ∨ width-t ≤ b := by grind

-- For either link endpoint, blend the two support bounds. The
-- projected displacements va and vb already include interval width.
theorem solidBlend (f g a b va vb arc t : Rat)
    (left : a*a ≤ f) (right : b*b ≤ g)
    (loss : vb-va+2*arc ≤ (a+b)*(a+b))
    (start : 0 ≤ t) (finish : t ≤ 1) :
    0 ≤ (1-t)*(f+t*(va-arc)) + t*(g-(1-t)*(vb+arc)) := by
  have := strandClear f g a b (vb-va+2*arc) t left right loss start finish
  grind

-- The same bilinear form describes the squared clearance at equal
-- arguments and the mixed coefficient between different poses.
def combination (x y : Rat) (a b : Vec) : Vec :=
  ⟨x*a.x+y*b.x, x*a.y+y*b.y, x*a.z+y*b.z⟩

theorem fiberPolarization (a b c d : Vec) (r s p q x y : Rat) :
    dot (combination x y a b) (combination x y c d) - (x*r+y*s)*(x*p+y*q) =
      (dot a c-r*p)*x*x + (dot a d-r*q + (dot b c-s*p))*x*y + (dot b d-s*q)*y*y := by
  dsimp [combination, dot]
  grind

-- The polarized gap along a tapered link has the form
-- f*x^2 + g*x*y + h*y^2 with x=1-u, y=u. The same rule
-- applies to the time interpolation on a certified span.
theorem fiberQuadratic (f g h x y : Rat)
    (left : 0 ≤ f) (right : 0 ≤ h) (a : 0 ≤ x) (b : 0 ≤ y)
    (mixed : 0 ≤ g ∨ g*g ≤ 4*f*h) : 0 ≤ f*x*x+g*x*y+h*y*y := by
  by_cases positive : 0 ≤ g
  · have l := Rat.mul_nonneg left (square x)
    have r := Rat.mul_nonneg right (square y)
    have m := Rat.mul_nonneg positive (Rat.mul_nonneg a b)
    grind
  have discr := mixed.resolve_left positive
  have nonzero : f ≠ 0 := by
    intro zero
    subst f
    simp at discr
    have := square g
    have eq : g*g = 0 := by grind
    have := Rat.mul_eq_zero.mp eq
    grind
  have rem := Rat.mul_nonneg (show 0 ≤ 4*f*h-g*g by grind) (square y)
  have sq := square (2*f*x+g*y)
  have prod : 0 ≤ f*(f*x*x+g*x*y+h*y*y) := by grind
  by_cases ok : 0 ≤ f*x*x+g*x*y+h*y*y
  · exact ok
  have := Rat.mul_nonneg left (show 0 ≤ -(f*x*x+g*x*y+h*y*y) by grind)
  have eq : f*(f*x*x+g*x*y+h*y*y) = 0 := by grind
  have := (Rat.mul_eq_zero.mp eq).resolve_left nonzero
  grind

-- At each time endpoint, the two signed distances include the
-- linearly varying link radius. After fixing u, interpolate in time.
theorem fiberSlab (a b c d u t : Rat)
    (a0 : 0 ≤ a) (b0 : 0 ≤ b) (c0 : 0 ≤ c) (d0 : 0 ≤ d)
    (u0 : 0 ≤ u) (u1 : u ≤ 1) (t0 : 0 ≤ t) (t1 : t ≤ 1) :
    0 ≤ (1-u)*((1-t)*a+t*c) + u*((1-t)*b+t*d) := by
  have rev : 0 ≤ 1-t := by grind
  have left := Rat.mul_nonneg (show 0 ≤ 1-u by grind)
    (show 0 ≤ (1-t)*a+t*c by
      have := Rat.mul_nonneg rev a0
      have := Rat.mul_nonneg t0 c0
      grind)
  have right := Rat.mul_nonneg u0 (show 0 ≤ (1-t)*b+t*d by
    have := Rat.mul_nonneg rev b0
    have := Rat.mul_nonneg t0 d0
    grind)
  grind

private theorem squareOrder (x y : Rat) (pos : 0 ≤ x) (bound : y*y ≤ x*x) :
    y ≤ x := by
  by_cases ok : y ≤ x
  · exact ok
  have := Rat.mul_pos (show 0 < y-x by grind) (show 0 < y+x by grind)
  grind

-- Recover the unsquared support inequality when x and both radicals
-- are nonnegative. For a recessed tip the negative radius moves one
-- radical to the opposite side.
theorem fiberSupport (x u v : Rat)
    (pos : 0 ≤ x) (d : 0 ≤ x*x-u*u-v*v)
    (bound : 4*(u*u)*(v*v) ≤ (x*x-u*u-v*v)*(x*x-u*u-v*v)) :
    u+v ≤ x := by
  have := squareOrder (x*x-u*u-v*v) (2*u*v) d (by grind)
  exact squareOrder x (u+v) pos (by grind)

-- Straight-link fixture. Check the squared distance on either side
-- of the observed time with a 1/5000000 tick tolerance. The taper
-- is 87/2500. Require both samples on the approaching branch.
def straightEntry (sphere : Bool) (time scale : Int) : Bool :=
  let den := scale * 5000000
  let x := (4 - (if sphere then 0 else 1)) * den - 6*time*5000000
  let early := (x + 6*scale)*10000
  let late := (x - 6*scale)*10000
  let radius := (if sphere then 10870 else 1218) * 2500 * den
  let factor : Int := 2500*2500 - 87*87
  decide (0 < scale ∧ 0 ≤ time ∧ time ≤ scale ∧ 0 ≤ late ∧
    radius*radius ≤ early*early*factor ∧ late*late*factor ≤ radius*radius)

-- Horizontal transit across the upper link. All lengths and times
-- use the same denominator. Include the 10^-8 mm penetration threshold.
-- A centered extruded shape touches with the lower rim one mm closer
-- on both x and z. A sphere can approach off axis.
-- For a reported miss the closest possible transverse distance is
-- |y|, attained when the sphere crosses x = 0.
def straightBracket (sphere miss : Bool) (s x₀ x₁ y z lo hi : Int) : Bool :=
  let rim := if sphere then 0 else s
  let x := fun t => (-x₀-rim)*s - (x₁-x₀)*t
  let dSquared := fun t => x t * x t + y*y*s*s
  let scale : Int := 100000000
  let factor := (2500*2500 - 87*87)*scale*scale
  let radius := ((2500*(s-rim) + 87*(10*s-z+rim))*scale - 2500*s)*s
  decide (0 < s ∧ x₀ < 0 ∧ 0 < x₁ ∧ (sphere = true ∨ y = 0) ∧ 7*s ≤ z ∧ z ≤ 9*s) &&
    if miss then
      decide (sphere = true ∧ radius*radius ≤ y*y*s*s*factor)
    else
      decide (0 ≤ lo ∧ lo < hi ∧ hi ≤ s ∧ (hi-lo)*16777216 ≤ s ∧ 0 ≤ x hi ∧
        radius*radius ≤ dSquared lo * factor ∧ dSquared hi * factor < radius*radius)

end Sweep

namespace Strand
open Sweep

-- A signed impulse along a unit normal changes the node's momentum
-- and twice its kinetic energy. Tangential velocity can be arbitrary.
theorem nodeWork (v n : Vec) (m inv j : Rat)
    (unit : dot n n = 1) (inverse : m*inv = 1) :
    let out : Vec := ⟨v.x+inv*j*n.x,v.y+inv*j*n.y,v.z+inv*j*n.z⟩
    m*(dot out n-dot v n) = j ∧
    m*(dot out out-dot v v) = 2*j*dot v n + inv*j*j := by
  dsimp [dot] at *
  grind

-- p,r and q,h are the mobile weights on the left and right.
-- A moving pin contributes to approach, but has zero inverse mass.
def work (v inv j : Rat) := 2*j*v + inv*j*j

theorem projection (a b c d p q r h l k pin j : Rat)
    (positive : 0 ≤ l*p*p+k*q*q+l*r*r+k*h*h)
    (solve : a*p-b*q+c*r-d*h+pin + j*(l*p*p+k*q*q+l*r*r+k*h*h) = 0) :
    (a+l*p*j)*p-(b-k*q*j)*q+(c+l*r*j)*r-(d-k*h*j)*h+pin = 0 ∧
    work a l (p*j) + work b k (-q*j) + work c l (r*j) + work d k (-h*j)
      ≤ -2*j*pin := by
  have loss := Rat.mul_nonneg (square j) positive
  constructor
  · grind
  · have identity : work a l (p*j) + work b k (-q*j) + work c l (r*j) + work d k (-h*j)
        = -2*j*pin - j*j*(l*p*p+k*q*q+l*r*r+k*h*h) := by
      unfold work
      grind
    rw [identity]
    exact (show ∀ x y : Rat, 0 ≤ y → x-y ≤ x by grind) _ _ loss

theorem freeMomentum (p q r h j : Rat) (left : p+r = 1) (right : q+h = 1) :
    p*j-q*j+r*j-h*j = 0 := by grind

end Strand

namespace Strand
open Sweep

-- For one principal axis, two roots on the same body add their
-- signed linear or angular coefficients before squaring. Here m
-- is mass for translation and moment of inertia for rotation.
theorem sharedAxis (v a b m inv j : Rat) (inverse : m*inv = 1) :
    let out := v+inv*a*j+inv*b*j
    let k := inv*(a+b)*(a+b)
    (a+b)*(out-v) = j*k ∧
    m*(out*out-v*v) = work ((a+b)*v) k j := by
  dsimp [work]
  grind

-- Work terms sum across independent axes and bodies.
theorem sumWork (v w d e j : Rat) :
    work v d j + work w e j = work (v+w) (d+e) j := by
  unfold work
  grind

-- Node and dynamic root work together. Only a prescribed moving
-- support can supply external work to this frozen normal solve.
theorem coupled (nodes roots driven dn dr j : Rat)
    (positive : 0 ≤ dn+dr)
    (solve : nodes+roots+driven+j*(dn+dr) = 0) :
    work nodes dn j + work roots dr j ≤ -2*j*driven := by
  have loss := Rat.mul_nonneg (square j) positive
  rw [sumWork]
  have identity : work (nodes+roots) (dn+dr) j =
      -2*j*driven-j*j*(dn+dr) := by
    unfold work
    grind
  rw [identity]
  exact (show ∀ x y : Rat, 0 ≤ y → x-y ≤ x by grind) _ _ loss

end Strand

namespace Attachment
open Sweep

def scale (s : Rat) (a : Vec) : Vec := ⟨s*a.x,s*a.y,s*a.z⟩
def cross (a b : Vec) : Vec :=
  ⟨a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x⟩

-- The point contribution assembled in the inertia tensor is the torque
-- of the linear correction m (w × r) about the carrier center.
theorem inertia (r w : Vec) (m : Rat) :
    cross r (scale m (cross w r)) =
      sub (scale (m * dot r r) w) (scale (m * dot r w) r) := by
  dsimp [dot,sub,cross,scale]
  congr 1 <;> grind

-- M includes the carrier and every mobile node, c is their weighted
-- center relative to the carrier. P and L are requested corrections.
-- Multiplying the solved spin by the inertia about the original center
-- gives Iw. The centered tensor subtracts M c × (w × c) from Iw.
theorem balance (M : Rat) (c w P L Iw u : Vec)
    (translation : scale M u = P)
    (spin : sub Iw (scale M (cross c (cross w c))) = sub L (cross c P)) :
    let v := sub u (cross w c)
    sub (scale M v) (scale (-M) (cross w c)) = P ∧
    sub Iw (scale (-M) (cross c v)) = L := by
  subst P
  cases Iw
  cases L
  dsimp [sub,scale,cross] at *
  simp only [Vec.mk.injEq] at *
  grind

-- Free fall is insensitive to whether the rigid step used mean or
-- final velocity to advance its position. All velocities here are
-- multiplied by dt, and g denotes gravity times dt squared.
theorem freeFall (x v g travel drag spring out : Rat)
    (positive : 0 ≤ spring)
    (predict : (1+spring)*out = (v-travel)*drag + travel+x +
      drag*(g-(v+g-travel)) + (x+travel)*spring) :
    out = x+travel := by
  have same : (1+spring)*(out-(x+travel)) = 0 := by grind
  have nz : 1+spring ≠ 0 := by grind
  have diff := (Rat.mul_eq_zero.mp same).resolve_left nz
  grind

end Attachment

namespace Energy

-- One coordinate. x is displacement from rest, d the correction,
-- k spring stiffness and f the signed gravitational force.
theorem projection (x d k f : Rat) :
    (k*(x+d)*(x+d)/2 - f*(x+d)) - (k*x*x/2 - f*x) =
      (k*x-f)*d + k*d*d/2 := by
  grind

-- Local passivity requires the kinetic loss to cover any increase
-- in stored energy. The terms here are summed over all affected bodies.
theorem passive (beforeK afterK beforeU afterU : Rat)
    (covered : afterU-beforeU ≤ beforeK-afterK) :
    afterK+afterU ≤ beforeK+beforeU := by
  grind

-- Compose adjacent verified intervals including signed external work.
theorem compose (start mid finish workA workB boundA boundB : Rat)
    (a : mid-start-workA ≤ boundA) (b : finish-mid-workB ≤ boundB) :
    finish-start-(workA+workB) ≤ boundA+boundB := by
  grind

end Energy

namespace Energy

-- A single shared denominator for all quantities cancels. The
-- reported total, residual and peak fields are deliberately omitted.
structure Reading where
  rigid : Int
  fiber : Int
  spring : Int
  restoring : Int
  gravity : Int
  input : Int
  forceWork : Int
  torqueWork : Int
  motorWork : Int

def net (r : Reading) : Int :=
  r.rigid + r.fiber + r.spring + r.restoring + r.gravity -
    r.input - r.forceWork - r.torqueWork - r.motorWork

def withinNanojoule (scale : Int) (a b : Reading) : Bool :=
  decide (0 < scale ∧ (net b - net a) * 1000000000 < scale)

end Energy
namespace FiberFriction

-- Eliminate the normal row of a symmetric 3x3 contact response.
-- The reduced system includes the normal/tangent spin coupling.
-- Equations are multiplied by a (normal inverse mass) to avoid division.
theorem coupled (a b c d e f vn vu vv j k l lam : Rat)
    (positive : 0 < a)
    (normal : a*j = -vn-b*k-c*l)
    (first : (a*d-b*b+a*lam)*k + (a*e-b*c)*l = b*vn-a*vu)
    (second : (a*e-b*c)*k + (a*f-c*c+a*lam)*l = c*vn-a*vv) :
    vn+a*j+b*k+c*l = 0 ∧
    vu+b*j+d*k+e*l = -lam*k ∧
    vv+c*j+e*k+f*l = -lam*l := by
  have nz : a ≠ 0 := by grind
  have x : a*(vu+b*j+d*k+e*l+lam*k) = 0 := by
    have aux := congrArg (fun z => b*z) normal
    grind
  have y : a*(vv+c*j+e*k+f*l+lam*l) = 0 := by
    have aux := congrArg (fun z => c*z) normal
    grind
  have := (Rat.mul_eq_zero.mp x).resolve_left nz
  have := (Rat.mul_eq_zero.mp y).resolve_left nz
  grind

-- In the relative contact frame J dot (v0+v1) is twice the work.
-- A positive semidefinite response gives J dot (v1-v0) >= 0.
theorem passive (vn vu vv j k l lam : Rat) (rate : 0 ≤ lam)
    (response : 0 ≤ j*(0-vn)+k*(-lam*k-vu)+l*(-lam*l-vv)) :
    j*vn+k*(vu-lam*k)+l*(vv-lam*l) ≤ 0 := by
  have := Rat.mul_nonneg rate (Sweep.square k)
  have := Rat.mul_nonneg rate (Sweep.square l)
  grind

end FiberFriction
