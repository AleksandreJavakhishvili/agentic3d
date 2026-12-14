-- Rigid impulses carry mass, unlike the per-mass fiber readings.
structure RigidReading where
  s : Int
  mu : Int
  restitution : Int
  threshold : Int
  normal : Contact.Vec
  initial : Contact.Vec
  final : Contact.Vec
  push : Contact.Vec

def RigidReading.accepts (r : RigidReading) : Bool :=
  Contact.accepts r.s r.mu r.restitution r.threshold r.normal r.initial r.final r.push
