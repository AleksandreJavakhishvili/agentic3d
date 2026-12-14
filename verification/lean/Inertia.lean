-- Include after Contact, Balance and Carrier. Test the absolute momenta
-- on both sides of an instantaneous impulse at one fixed orientation.
namespace Inertia
open Contact Balance

-- Absolute 1e-8 plus 1e-12 times the L1 magnitude of the prediction.
def agrees (scale : Int) (prediction reported : Vec) : Bool :=
  let size := prediction.x.natAbs + prediction.y.natAbs + prediction.z.natAbs
  let error := sub prediction reported
  let tolerance := 10000*scale.natAbs + size
  decide ((dot error error).natAbs * 10^24 ≤ tolerance^2)

def momentum (s mass : Int) (xyz : Vec) (w : Int) (body : Body)
    (rot : Carrier.Motion → Vec) : Bool :=
  let check := fun (b : State) =>
    agrees (s*s) (mul mass b.v) (mul s b.p) &&
    agrees (240*s^8) (rot ⟨b.v,b.w,xyz,w⟩) (mul (240*s^7) b.l)
  decide (0 < s ∧ 0 < mass) &&
  Carrier.unitRotation s xyz w && check body.initial && check body.final

def accepts (s mass : Int) (shape : Nat) (dims xyz : Vec) (w : Int) (body : Body) : Bool :=
  decide (shape ≤ 2 ∧ 0 < dims.x ∧ 0 < dims.y ∧ 0 < dims.z) &&
    momentum s mass xyz w body (Carrier.angular shape dims mass)

end Inertia
