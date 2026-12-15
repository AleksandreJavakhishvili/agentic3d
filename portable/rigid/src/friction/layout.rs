//! Order contact triples and joint axes for a banded solve. Promote
//! shared bodies to the dense border only within the solver's work budget.
use crate::{islands, LIMIT};

pub(super) fn fits(n: usize, band: usize, width: usize, direct: usize) -> bool {
    let w = width as u64;
    let b = band as u64 + 1;
    let work = n as u64 * (b * b + w * (2 * b + w.min(12))) + (w + direct as u64).pow(3);
    work <= 72u64.pow(3).max(n as u64 * 1024)
}

pub(crate) struct Layout {
    pub band: usize,
    pub hubs: usize,
    pub ids: Vec<usize>,
    pub axes: Vec<usize>,
}

// Endpoints arrive in contact-first order, one pair per logical row.
// Output indices refer to the joint-first storage of coupled packets.
pub(crate) fn plan(pairs: &[[usize; 2]], contacts: usize, bodies: usize) -> Option<Layout> {
    let n = pairs.len() + 2 * contacts;
    if n > LIMIT {
        return None;
    }
    let joints = pairs.len() - contacts;
    let mut shared = vec![0; bodies + 1];
    let mut hubs = 0;
    let mut order: Vec<_> = (0..pairs.len()).collect();
    let mut first = vec![usize::MAX; bodies + 1];
    let mut counts = vec![0; bodies + 1];
    let mut neighbor = vec![0; bodies + 1];
    let mut axes = Vec::with_capacity(n);
    loop {
        let local = |id: usize| id != 0 && shared[id] == 0;
        if joints != 0 || hubs != 0 {
            islands::permutation(&mut order, |i| {
                pairs[i].map(|id| if local(id) { id } else { 0 })
            })?;
        }
        first.fill(usize::MAX);
        counts.fill(0);
        neighbor.fill(0);
        axes.clear();
        let (mut band, mut direct) = (2, 0);
        let (mut busiest, mut bridge) = (0, 0);
        for &i in &order {
            let pair = pairs[i];
            let start = axes.len();
            if i < contacts {
                let at = joints + 3 * i;
                axes.extend(at..at + 3);
            } else {
                axes.push(i - contacts);
            }
            let width = axes.len() - start;
            if hubs > 0 && !pair.iter().any(|&id| local(id)) {
                direct += width;
            }
            for side in 0..2 {
                let id = pair[side];
                if !local(id) {
                    continue;
                }
                if first[id] == usize::MAX {
                    first[id] = start;
                } else {
                    band = band.max(axes.len() - 1 - first[id]);
                }
                // Strict comparison preserves the first endpoint reaching
                // the maximum count, with three votes per contact.
                counts[id] += width;
                if counts[id] > counts[busiest] {
                    busiest = id;
                }
                let other = pair[1 - side];
                if shared[other] != 0 && bridge == 0 {
                    if neighbor[id] != 0 && neighbor[id] != other {
                        bridge = id;
                    }
                    neighbor[id] = other;
                }
            }
        }
        let over = !fits(n, band, 6 * hubs, direct);
        let hub = if over { busiest } else { bridge };
        if !over && hub == 0 {
            let mut next = hubs;
            for id in shared.iter_mut().skip(1) {
                if *id == 0 {
                    next += 1;
                    *id = next;
                }
            }
            return Some(Layout {
                band,
                hubs,
                ids: shared,
                axes,
            });
        }
        if hub == 0 || !fits(n, 0, 6 * (hubs + 1), direct) {
            return None;
        }
        hubs += 1;
        shared[hub] = hubs;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contact_triples_remain_contiguous_when_a_joint_connects_two_groups() {
        // Contact 0 reaches joint 0, which reaches contact 1. A fixed
        // endpoint cannot bring contact 2 into this group.
        let p = plan(&[[1, 0], [2, 3], [0, 4], [1, 2]], 3, 4).unwrap();
        assert_eq!((p.band, p.hubs), (3, 0));
        assert_eq!(p.axes, [1, 2, 3, 0, 4, 5, 6, 7, 8, 9]);
    }

    #[test]
    fn bridge_between_two_hubs_is_promoted_after_the_band_fits() {
        let mut pairs = vec![[1, 3], [3, 2]];
        for i in 0..24 {
            pairs.push([1, 4 + i * 2]);
            pairs.push([2, 5 + i * 2]);
        }
        let p = plan(&pairs, pairs.len(), 51).unwrap();
        assert_eq!((p.band, p.hubs), (2, 3));
        assert_eq!(&p.ids[..4], &[0, 1, 2, 3]);
        assert_eq!(p.axes, (0..150).collect::<Vec<_>>());
    }

    #[test]
    fn selected_hub_ids_are_dense_and_respect_first_maximum() {
        let pairs: Vec<_> = (1..=32).map(|i| [i, 33]).collect();
        let p = plan(&pairs, 32, 33).unwrap();
        assert_eq!((p.band, p.hubs, p.ids[33]), (2, 1, 1));
        assert_eq!(p.ids[1], 2);
        assert_eq!(p.ids[32], 33);
        assert!(plan(&[[1, 2]; 25], 25, 2).is_none());
    }
}
