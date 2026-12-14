-- Independent of the velocity solver's row elimination. At unit joint
-- speed the minimum of twice the kinetic energy is the effective mass.
namespace Joint
open Contact Balance

private def momentumAt (s : Int) (b : BodySample) (spin : Vec) : Vec :=
  Mechanical.angular s b.shape b.dims b.mass b.assembly ⟨⟨0,0,0⟩,spin,b.xyz,b.w⟩

-- Compare the reciprocal without a rounded division. The relative
-- tolerance is dimensionless and applies even for very large inertias.
private def reciprocal (s inverse num den : Int) : Bool :=
  decide (s > 0 ∧ inverse > 0 ∧ num > 0 ∧ den > 0 ∧
    (inverse*num-s*den).natAbs * 10^9 ≤ s*den)

private def anchored (s inverse : Int) (body : BodySample) (arm v u : Vec) : Bool :=
  let d := sub (mul s v) (cross u arm)
  let k := dot u (momentumAt s body u) + 240*s^4*body.mass*dot d d
  reciprocal s inverse k (240*s^9)

-- Check the elimination used by floating. For columns x,y,z and load g,
-- the adjugate product solves M q = det(M) g without any division.
def adjugateProduct (x y z g : Vec) : Vec :=
  ⟨dot g (cross y z), dot g (cross z x), dot g (cross x y)⟩

def matrixVector (x y z v : Vec) : Vec :=
  add (mul v.x x) (add (mul v.y y) (mul v.z z))

theorem eliminate (x y z g : Vec) :
    matrixVector x y z (adjugateProduct x y z g) = mul (dot x (cross y z)) g := by
  unfold matrixVector adjugateProduct mul add dot cross
  simp only [Vec.mk.injEq]
  grind

-- The cost above the stationary value is the quadratic cost of
-- displacement from it. Cross terms cancel for symmetric M.
theorem completeSquare (x y z g w : Vec) (det : Int)
    (hx : x.y = y.x) (hy : x.z = z.x) (hz : y.z = z.y)
    (hdet : det = dot x (cross y z)) :
    let q := adjugateProduct x y z g
    let d := add (mul det w) q
    det*(det*(dot w (matrixVector x y z w) + 2*dot g w) + dot g q) =
      dot d (matrixVector x y z d) := by
  let q := adjugateProduct x y z g
  have hq : matrixVector x y z q = mul det g := by
    rw [hdet]
    exact eliminate x y z g
  have shift : matrixVector x y z (add (mul det w) q) =
      add (mul det (matrixVector x y z w)) (mul det g) := by
    rw [← hq]
    generalize q = v
    unfold matrixVector mul add
    simp only [Vec.mk.injEq]
    grind
  change det*(det*(dot w (matrixVector x y z w) + 2*dot g w) + dot g q) =
    dot (add (mul det w) q) (matrixVector x y z (add (mul det w) q))
  rw [shift]
  have symmetric : dot q (matrixVector x y z w) = dot w (mul det g) := by
    rw [← hq]
    unfold matrixVector dot mul add
    simp only
    grind
  generalize matrixVector x y z w = v at symmetric ⊢
  unfold add
  unfold mul dot at symmetric ⊢
  simp only at symmetric ⊢
  grind

-- The three leading minors tested by floating suffice for the sign.
theorem nonnegative (x y z w : Vec)
    (hx : x.y = y.x) (hy : x.z = z.x) (hz : y.z = z.y)
    (a : 0 < x.x) (b : 0 < x.x*y.y-x.y*y.x) (c : 0 < dot x (cross y z)) :
    0 ≤ dot w (matrixVector x y z w) := by
  let minor := x.x*y.y-x.y*y.x
  let det := dot x (cross y z)
  let t := minor*w.y + (x.x*y.z-x.y*x.z)*w.z
  have squares : x.x*minor*dot w (matrixVector x y z w) =
      minor*(dot x w)^2 + t^2 + x.x*det*w.z^2 := by
    unfold t minor det matrixVector add mul dot cross
    simp only
    grind
  have sign : 0 ≤ minor*(dot x w)^2 + t^2 + x.x*det*w.z^2 := by
    have hp : 0 < minor := b
    have hq : 0 < det := c
    have sq (n : Int) : 0 ≤ n^2 := by
      by_cases h : 0 ≤ n
      · have hpos := Int.mul_nonneg h h
        grind
      · have hneg := Int.mul_nonneg (show 0 ≤ -n by omega) (show 0 ≤ -n by omega)
        grind
    exact Int.add_nonneg (Int.add_nonneg
      (Int.mul_nonneg (by omega) (sq _)) (sq _))
      (Int.mul_nonneg (Int.mul_nonneg (by omega) (by omega)) (sq _))
  rw [← squares] at sign
  have pos : 0 < x.x*minor := Int.mul_pos a b
  exact Int.nonneg_of_mul_nonneg_right sign pos

-- Eliminate center-of-mass translation. At relative twist (v,u) and
-- common spin w, twice the energy is
--   w·Ia w + (w+u)·Ib(w+u) + reducedMass * |d + w × r|².
-- Minimize the remaining 3D quadratic by its adjugate. All columns and
-- the linear term share scale 240*s^9 after multiplying by total mass.
private def floating (s inverse : Int) (a b : BodySample) (ra rb v u : Vec) : Bool :=
  let total := a.mass + b.mass
  let weight := 240*s^4*a.mass*b.mass
  let r := sub ra rb
  let d := sub (mul s v) (cross u rb)
  let column := fun w => add
    (mul total (add (momentumAt s a w) (momentumAt s b w)))
    (mul weight (cross r (cross w r)))
  let x := column ⟨s,0,0⟩
  let y := column ⟨0,s,0⟩
  let z := column ⟨0,0,s⟩
  let spin := momentumAt s b u
  let g := add (mul total spin) (mul weight (cross r d))
  let c := total * dot u spin + weight * dot d d
  let det := dot x (cross y z)
  let adj := adjugateProduct x y z g
  decide (x.y = y.x ∧ x.z = z.x ∧ y.z = z.y ∧ x.x > 0 ∧ x.x*y.y > x.y*y.x ∧ det > 0) &&
    reciprocal s inverse (c*det-s*dot g adj) (240*s^9*total*det)

def effective (s inverse : Int) (row : Reaction) (a b : Option BodySample) : Bool :=
  let zero : Vec := ⟨0,0,0⟩
  let v := if row.kind = 3 then row.axis else zero
  let u := if row.kind = 2 then row.axis else zero
  decide (row.kind = 2 ∨ row.kind = 3) &&
  match a, b with
  | none, none => false
  | some body, none => anchored s inverse body row.armA v u
  | none, some body => anchored s inverse body row.armB v u
  | some first, some second => floating s inverse first second row.armA row.armB v u

end Joint
