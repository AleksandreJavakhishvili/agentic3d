import Std

namespace Chain

-- One normal speed is affected by the sum of cross response times
-- tangential impulse change, for both axes of every neighboring point.
structure Update where
  rx : Int
  ry : Int
  dx : Int
  dy : Int

def applyUpdates (v : Int) : List Update → Int
  | [] => v
  | c :: tail => applyUpdates (v + c.rx*c.dx + c.ry*c.dy) tail

theorem independent (v : Int) (updates : List Update)
    (zero : ∀ c ∈ updates, c.rx = 0 ∧ c.ry = 0) :
    applyUpdates v updates = v := by
  induction updates with
  | nil => rfl
  | cons c tail ih =>
    have h := zero c (by simp)
    simp only [applyUpdates, h.1, h.2, Int.zero_mul, Int.add_zero]
    exact ih (fun d hd => zero d (by simp [hd]))

-- n equal masses, incoming speed v. All followers share one final
-- speed and the first gap opens at v. Only axial energy is conserved.
theorem elastic (n v leader follower : Int)
    (momentum : leader + (n-1)*follower = v)
    (separation : follower - leader = v) :
    n*follower = 2*v ∧ leader^2 + (n-1)*follower^2 = v^2 := by
  have speed : n*follower = 2*v := by
    rw [Int.sub_mul, Int.one_mul] at momentum
    omega
  have h : leader = follower - v := by omega
  have product := congrArg (fun x => x*follower) speed
  constructor
  · exact speed
  · rw [h]
    grind

-- Exact integer comparisons in velocity units scaled by s. The first
-- sphere has unit radius and inverse moment 5/2. The contact budget
-- is half the axial impulse, as both friction coefficients are 1/2.
def accepts (s spin leader y w neighborY neighborW : Int) (followers : List Int) : Bool :=
  let n := (followers.length : Int)+1
  let v := 120*s
  let near := fun (err : Int) => decide (-s ≤ err*1000000000 ∧ err*1000000000 ≤ s)
  let axial := fun (x : Int) => decide (-n*s ≤ (n*x-2*v)*1000000000 ∧ (n*x-2*v)*1000000000 ≤ n*s)
  let slip := y-neighborY+w+neighborW
  decide (s > 0 ∧ n ≥ 2) && axial (leader+v) && followers.all axial &&
  near (2*(w-spin)-5*y) &&
  (if spin = 900*s then decide (slip > 0) && near (2*y+v-leader)
   else near slip)

end Chain
