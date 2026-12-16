//! Transport the foot point with the support, keeping the walker upright.
//! The host supplies poses along the authored path, including long turns.
use super::super::{arc, Rigid, World};
use crate::{
    geometry::{add, length, local, rotate, sub, Q, V},
    walk::{Command, Hit, Motion},
};

type Result<T> = std::result::Result<T, &'static str>;
#[derive(Clone, Copy)]
pub struct PlatformPose {
    pub position: V,
    pub orientation: Q,
}
pub struct PlatformPath {
    pub id: usize,
    pub poses: Vec<PlatformPose>,
}
impl PlatformPose {
    fn apply(self, b: &mut Rigid) -> Result<()> {
        let q2 = self.orientation.iter().map(|x| x * x).sum::<f64>();
        if !(length(self.position).is_finite() && (q2 - 1.).abs() < 1e-6) {
            return Err("Invalid platform pose");
        }
        b.body.position = self.position;
        b.body.orientation = self.orientation;
        Ok(())
    }
}
impl World {
    pub fn move_platform(&mut self, id: usize, pose: PlatformPose) -> Result<()> {
        if id >= self.fixed
            || self.spawns.contains_key(&id)
            || self.walk_surfaces.contains_key(&id)
            || self.fixed != self.bodies.len()
        {
            return Err("Expected a primitive platform in a walking world");
        }
        pose.apply(&mut self.bodies[id])
    }
}

fn seat(probe: &mut Rigid, platform: &Rigid, p: V, skin: f64) -> Result<Option<(f64, V)>> {
    let range = probe.bound + platform.bound + 5. * skin;
    probe.body.position = [p[0], p[1], platform.body.position[2] + range];
    let Some((t, n)) = arc::cast(probe, platform, [0., 0., -2. * range])? else {
        return Ok(None);
    };
    if n[2] <= 1e-7 {
        return Ok(None);
    }
    Ok(Some((
        probe.body.position[2] - t * 2. * range + skin / n[2],
        n,
    )))
}

pub(super) fn carry(
    probe: &Rigid,
    initial: &Rigid,
    path: &PlatformPath,
    command: &Command,
    motion: &mut Motion,
    mut cast: impl FnMut(V, V) -> Result<Option<Hit>>,
) -> Result<()> {
    let mut rider = probe.clone();
    let mut platform = initial.clone();
    let skin = command.skin;
    let tolerance = 5. * skin;
    let mut p = motion.position;
    let offset = (rider.body.reach(motion.normal) + skin) / motion.normal[2];
    let foot = add(p, [0., 0., -1.], offset);
    let anchor = local(initial.body.orientation, sub(foot, initial.body.position));
    for &pose in &path.poses {
        pose.apply(&mut platform)?;
        let mut target = add(pose.position, rotate(pose.orientation, anchor), 1.);
        target[2] += offset;
        let Some((height, _)) = seat(&mut rider, &platform, target, skin)? else {
            break;
        };
        target[2] = height;
        let travel = sub(target, p);
        if let Some(hit) = cast(p, travel)? {
            p = add(p, travel, hit.fraction);
            motion.blocked = true;
            break;
        }
        p = target;
    }
    path.poses
        .last()
        .ok_or("Empty platform path")?
        .apply(&mut platform)?;
    motion.grounded = false;
    if let Some((height, n)) = seat(&mut rider, &platform, p, skin)? {
        if height > p[2] + tolerance {
            if cast(p, [0., 0., height - p[2]])?.is_some() {
                return Err("Walking character trapped above platform");
            }
            p[2] = height;
        }
        motion.grounded = n[2] >= command.min_up - 1e-7 && p[2] - height <= tolerance;
    }
    motion.position = p;
    Ok(())
}

// A translating obstacle sweeps a stationary character in its own frame.
// Only the remaining motion along the contact normal becomes a push.
pub(super) fn push(
    probe: &Rigid,
    initial: &Rigid,
    path: &PlatformPath,
    command: &Command,
    motion: &mut Motion,
    mut cast: impl FnMut(V, V) -> Result<Option<Hit>>,
) -> Result<()> {
    let end = path.poses.last().ok_or("Empty platform path")?;
    let travel = sub(initial.body.position, end.position);
    let range = length(travel);
    if range < 1e-9
        || path
            .poses
            .iter()
            .any(|pose| pose.orientation != initial.body.orientation)
    {
        return Ok(());
    }
    let vertical = travel[0] == 0. && travel[1] == 0.;
    if !vertical && travel[2] != 0. {
        return Ok(());
    }
    let mut rider = probe.clone();
    rider.body.position = motion.position;
    let Some((time, n)) = arc::cast(&rider, initial, travel)? else {
        return Ok(());
    };
    let closing = -crate::geometry::dot(&travel, &n);
    if (vertical && closing < range * (1. - 1e-7)) || (!vertical && n[2].abs() > 1e-6) {
        return Ok(());
    }
    let axis = if vertical {
        [0., 0., -travel[2].signum()]
    } else {
        n
    };
    let correction = crate::geometry::scale(axis, closing * (1. - time) + command.skin);
    let fraction = cast(motion.position, correction)?.map_or(1., |hit| hit.fraction);
    if (1. - fraction) * length(correction) > command.skin * 0.1 {
        return Err("Walking character trapped by moving obstacle");
    }
    let delta = crate::geometry::scale(correction, fraction);
    motion.position = add(motion.position, delta, 1.);
    motion.pushes.push((path.id, delta));
    let rising = vertical && delta[2] > 0.;
    motion.blocked |= !rising;
    if rising {
        motion.grounded = true;
        motion.support = Some(path.id);
        motion.triangle = None;
    } else if vertical || motion.grounded {
        let floor = cast(motion.position, [0., 0., -5. * command.skin])?
            .filter(|h| h.normal[2] >= command.min_up - 1e-7);
        motion.grounded = floor.is_some();
        motion.support = floor.map(|h| h.id);
        motion.triangle = floor.and_then(|h| h.triangle);
    }
    if vertical {
        motion.vertical_speed = if motion.grounded {
            0.
        } else {
            motion.vertical_speed.min(0.)
        }
    }
    Ok(())
}
