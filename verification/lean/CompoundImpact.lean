-- Contact and spring certificates share the same reconstruction of the
-- root inertia. The binary scale is a power of two at least 2^64.
namespace CompoundImpact
open Contact Balance

def accepts (s mass : Int) (shape : Nat) (dims xyz : Vec) (w : Int)
    (body : Body) (a : Mechanical.Assembly) : Bool :=
  let pi := 884279719003555*s / 281474976710656
  decide (pi*281474976710656 = 884279719003555*s) &&
  Mechanical.validAssembly s pi mass a &&
  Inertia.momentum s mass xyz w body (Mechanical.angular s shape dims mass (some a))

-- The member and assembly arms are world vectors frozen before correction.
-- Rotate the root-frame displacement with the same unit-norm correction
-- used for spring mounts, and compare at denominator s^3.
def arm (s : Int) (a : Mechanical.Assembly) (index : Nat)
    (xyz : Vec) (w : Int) (member reported : Vec) : Bool :=
  match a.parts[index]? with
  | none => false
  | some p =>
    let expected := Mechanical.worldPoint s ⟨member, xyz, w, sub p.center a.center⟩
    Inertia.agrees (s^3) expected (mul (s*s) reported)

end CompoundImpact
