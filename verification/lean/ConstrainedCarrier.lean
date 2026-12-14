-- Loaded after RotationReaction and Carrier. No drift occurs between
-- the two readings of the strand impulse solve.
namespace ConstrainedCarrier
open Contact RotationReaction

def accepts (axis : Axis) (r : Vec) (s mass dt : Int) (shape : Nat) (dims : Vec)
    (a b : Carrier.Motion) (loads : List Carrier.Load) : Bool :=
  decide (a.xyz.x = b.xyz.x ∧ a.xyz.y = b.xyz.y ∧ a.xyz.z = b.xyz.z ∧ a.w = b.w) &&
  allowed axis a.spin && allowed axis b.spin && supported axis r &&
  Carrier.accepts s mass dt shape dims a b loads r

end ConstrainedCarrier
