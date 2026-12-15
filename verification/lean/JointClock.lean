-- The native clock divides each substep into N regular intervals.
-- Entry contacts may split them again. Start and finish use grid units.
namespace Joint

def interval (s tick substeps divisions start finish h : Int) : Bool :=
  let actual := h * substeps * divisions * s
  let expected := tick * (finish - start)
  decide (0 < s ∧ 0 < tick ∧ 0 < h ∧ 0 < substeps ∧ 0 < divisions ∧
    0 ≤ start ∧ start < finish ∧ finish ≤ divisions*s ∧
    (actual - expected).natAbs * 10^15 ≤ expected.natAbs)
end Joint
