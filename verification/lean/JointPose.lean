-- Include after JointGeometry. These bounds apply at a recorded solve.
namespace Joint
open Contact Balance

private def overrun (r : Reaction) (value low high : Int) : Int :=
  if r.limited then max 0 (max (low - value) (value - high)) else 0

-- Anchor coordinates carry scale s^3. Project out slider motion without
-- dividing by the squared axis length, then include excess slider travel.
def linearBound (s bound value low high : Int) (r : Reaction) (a b : Mount) : Bool :=
  let ra := Carrier.rotate a.pose.xyz a.pose.w a.offset
  let rb := Carrier.rotate b.pose.xyz b.pose.w b.offset
  let d := add (mul (s*s) (sub b.center a.center)) (sub rb ra)
  decide (0 < s ∧ 0 ≤ bound) &&
    if r.kind = 3 then
      let q := compose a.pose a.frame
      let axis := Carrier.rotate q.xyz q.w ⟨1,0,0⟩
      let n := dot axis axis
      let u := cross d axis
      let extra := overrun r value low high
      decide (0 < n ∧ dot u u ≤ (bound*bound - extra*extra)*s^4*n)
    else decide (dot d d ≤ bound*bound*s^4)

-- Check the conservative 2 tan(theta/2) proxy by cross multiplication.
-- For a hinge, remove frame-local X twist before measuring swing.
def angularBound (s bound value low high : Int) (r : Reaction) (a b : Mount) : Bool :=
  let qa := compose a.pose a.frame
  let qb := compose b.pose b.frame
  let q := compose ⟨mul (-1) qa.xyz, qa.w⟩ qb
  let twistSq := if r.kind = 2 then q.xyz.x*q.xyz.x else 0
  let den := q.w*q.w + twistSq
  let num := dot q.xyz q.xyz - twistSq
  let extra := if r.kind = 2 then overrun r value low high else 0
  decide (0 < s ∧ 0 ≤ bound) &&
    (r.kind == 1 || decide (0 < den ∧ 4*s*s*num ≤ (bound*bound - extra*extra)*den))
end Joint
