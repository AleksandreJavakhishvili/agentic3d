-- Include after JointGeometry. Placement uses the evaluated root origin
-- and its local center of mass, before any driven motion or integration.
namespace Joint
open Contact Balance

structure Placement where
  origin : Vec
  rotation : Rotation
  center : Vec

private def initialAnchor (s : Int) (p : Placement) (m : Mount) : Vec :=
  add (mul (s*s) p.origin)
    (Carrier.rotate p.rotation.xyz p.rotation.w (add p.center m.offset))

-- Compare the directed axis without normalizing the scene vector or
-- taking a square root. The tangent error bound is relative to its length.
private def aligned (s : Int) (frame : Rotation) (axis : Vec) : Bool :=
  let direction := Carrier.rotate frame.xyz frame.w ⟨1,0,0⟩
  let error := cross direction axis
  decide (dot axis axis * 10^18 > s*s ∧ dot direction axis > 0 ∧
    dot error error * 10^20 ≤ s^4 * dot axis axis)

def initialized (s : Int) (anchor axis : Vec) (pa pb : Placement) (a b : Mount) : Bool :=
  let qa := compose pa.rotation a.frame
  let qb := compose pb.rotation b.frame
  let delta := compose ⟨mul (-1) qa.xyz, qa.w⟩ qb
  Carrier.unitRotation s pa.rotation.xyz pa.rotation.w &&
    Carrier.unitRotation s pb.rotation.xyz pb.rotation.w &&
    near s (sub a.offset anchor) &&
    near (s^3) (sub (initialAnchor s pa a) (initialAnchor s pb b)) &&
    near (s^4) delta.xyz && aligned s a.frame axis
end Joint
