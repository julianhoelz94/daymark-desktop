//! Retain the newest automatic version in each occupied UTC period, unioned across tiers.

use super::{
    archive,
    catalog::{Destination, HOUR, Policy, Version},
};
use crate::Result;
use std::collections::BTreeSet;

/// Select a period once. Empty periods never consume capacity or create synthetic history.
fn first<K: Ord>(periods: &mut BTreeSet<K>, key: K, count: u32) -> bool {
    periods.len() < count as usize && periods.insert(key)
}

/// Reverse commit order breaks ties between versions captured in the same millisecond.
pub(crate) fn keep<'a>(items: &'a [Version], policy: &Policy) -> BTreeSet<&'a str> {
    let mut days = BTreeSet::new();
    let mut weeks = BTreeSet::new();
    let mut months = BTreeSet::new();
    let mut protected = BTreeSet::new();
    for item in items.iter().rev() {
        if item.manual || item.pinned {
            protected.insert(item.id.as_str());
            continue;
        }
        let day = item.source.time / (24 * HOUR);
        let daily = first(&mut days, day, policy.daily);
        // 1970-01-01 was a Thursday, three days after the start of the week.
        let weekly = first(&mut weeks, (day + 3) / 7, policy.weekly);
        let monthly = first(&mut months, &item.source.month, policy.monthly);
        if daily
            || weekly
            || monthly
            || days.is_empty() && weeks.is_empty() && months.is_empty() && protected.is_empty()
        {
            protected.insert(item.id.as_str());
        }
    }
    protected
}

/// Validate retained versions first. Interrupted removals resume only for known obsolete names.
pub(super) fn prune(target: &mut Destination) -> Result<()> {
    let protected = keep(&target.history, &target.policy);
    if protected.len() == target.history.len() {
        return Ok(());
    }
    archive::connected(target)?;
    for item in &target.history {
        if protected.contains(item.id.as_str()) {
            archive::verify(target, item)?;
        }
    }
    let retired: BTreeSet<_> = target
        .history
        .iter()
        .filter(|v| !protected.contains(v.id.as_str()))
        .map(|v| v.id.clone())
        .collect();
    for item in &target.history {
        if retired.contains(&item.id) {
            archive::retire(target, item)?;
        }
    }
    target.history.retain(|v| !retired.contains(&v.id));
    Ok(())
}

#[cfg(test)]
mod tests {
    //! Exercise 430 days of independent retention decisions without writing hundreds of backups.
    use super::*;
    use crate::session::schedule::catalog::Source;
    use rusqlite::Connection;
    use serde_json::json;

    /// A synthetic weekday calendar with extra gaps spanning leap day, DST and a year boundary.
    #[test]
    fn union_of_occupied_periods_preserves_manual_pinned_and_last_verified() {
        let db = Connection::open_in_memory().unwrap();
        let mut history = Vec::new();
        for day in (0..430).filter(|n| n % 7 < 5 && n % 13 != 0) {
            let time = 1_704_067_200_000u64 + day * 24 * HOUR;
            let month = db
                .query_row(
                    "SELECT strftime('%Y-%m',?1/1000,'unixepoch')",
                    [time as i64],
                    |row| row.get(0),
                )
                .unwrap();
            let source = Source {
                change: String::new(),
                revision: day as i64,
                time,
                month,
            };
            history.push(Version {
                id: day.to_string(),
                source,
                digest: String::new(),
                manual: false,
                pinned: false,
            });
        }
        let mut counts: Policy =
            serde_json::from_value(json!({"daily":14,"weekly":8,"monthly":12,"intervalHours":24}))
                .unwrap();
        let retained = keep(&history, &counts);
        let days: Vec<_> = history
            .iter()
            .filter(|v| retained.contains(v.id.as_str()))
            .map(|v| v.source.revision)
            .collect();
        assert_eq!(
            days,
            [
                120, 151, 179, 212, 242, 270, 304, 333, 365, 382, 389, 396, 402, 408, 409, 410,
                413, 414, 415, 417, 420, 421, 422, 423, 424, 427, 428
            ]
        );
        let mut tie = history.last().unwrap().clone();
        tie.id = "same-time".into();
        history.push(tie);
        history[0].manual = true;
        history[1].pinned = true;
        counts.daily = 1;
        counts.weekly = 2;
        counts.monthly = 2;
        assert_eq!(
            keep(&history, &counts),
            BTreeSet::from(["1", "2", "424", "same-time"])
        );
        counts.daily = 0;
        counts.weekly = 0;
        counts.monthly = 0;
        assert_eq!(
            keep(&history, &counts),
            BTreeSet::from(["1", "2", "same-time"])
        );
    }
}
