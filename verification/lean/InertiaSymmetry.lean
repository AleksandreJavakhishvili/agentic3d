-- The cross-term hypothesis of Balance.workChange follows from the
-- actual shape formula at a fixed pose. Scale factors cancel equally.
namespace Inertia
open Contact Balance Carrier

private theorem adjoint (q : Vec) (w : Int) (x y : Vec) :
    dot x (rotate q w y) = dot (rotate (mul (-1) q) w x) y := by
  unfold rotate add mul cross dot
  simp only
  grind

private theorem weighted (x y : Vec) (dx dy dz : Int) :
    dot x ⟨dx*y.x,dy*y.y,dz*y.z⟩ =
    dot y ⟨dx*x.x,dy*x.y,dz*x.z⟩ := by
  unfold dot
  simp only
  grind

private theorem scaleDot (x y : Vec) (m : Int) :
    dot x (mul m y) = m * dot x y := by
  unfold dot mul
  simp only
  grind

theorem symmetry (shape : Nat) (dims : Vec) (mass : Int) (q : Vec) (w : Int)
    (a b va vb : Vec) :
    dot a (angular shape dims mass ⟨vb,b,q,w⟩) =
    dot b (angular shape dims mass ⟨va,a,q,w⟩) := by
  unfold angular
  simp only [scaleDot, adjoint]
  congr 1
  exact weighted _ _ _ _ _

theorem angularWork (shape : Nat) (dims : Vec) (mass : Int) (q : Vec) (w : Int)
    (a b va vb : Vec) :
    let initial := angular shape dims mass ⟨va,a,q,w⟩
    let final := angular shape dims mass ⟨vb,b,q,w⟩
    dot b final - dot a initial = dot (add a b) (sub final initial) := by
  exact workChange _ _ _ _ (symmetry shape dims mass q w a b va vb)

-- The impulse work identity also holds for full off-diagonal tensors.
private theorem tensorSymmetry (t : Mechanical.Assembly) (h : Mechanical.symmetric t)
    (a b : Vec) :
    dot a (add (mul b.x t.x) (add (mul b.y t.y) (mul b.z t.z))) =
    dot b (add (mul a.x t.x) (add (mul a.y t.y) (mul a.z t.z))) := by
  unfold Mechanical.symmetric at h
  unfold dot add mul
  simp only
  grind

theorem compoundWork (s mass : Int) (shape : Nat) (dims q : Vec) (w : Int)
    (t : Mechanical.Assembly) (h : Mechanical.symmetric t) (a b va vb : Vec) :
    let rot := Mechanical.angular s shape dims mass (some t)
    let initial := rot ⟨va,a,q,w⟩
    let final := rot ⟨vb,b,q,w⟩
    dot b final - dot a initial = dot (add a b) (sub final initial) := by
  apply workChange
  simp only [Mechanical.angular, scaleDot, adjoint]
  congr 1
  exact tensorSymmetry t h _ _

end Inertia
