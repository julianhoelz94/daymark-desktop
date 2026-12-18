//! Gregorian recurrence calculation without system time, time zones or storage.
use super::INVALID;
use crate::{Result, meetings::request};
use serde_json::Value;

/// Day within the supported positive, four-digit Gregorian years.
#[derive(Clone, Copy)]
struct Day {
    /// Calendar year.
    year: u32,
    /// January = 1.
    month: u32,
    /// Day within the selected month.
    date: u32,
}

/// Days preceding a year. Day zero (0001-01-01) was a Monday.
fn preceding(year: u32) -> u32 {
    let n = year - 1;
    365 * n + n / 4 - n / 100 + n / 400
}

/// Month length also used to clamp each occurrence independently.
fn length(year: u32, month: u32) -> u32 {
    match month {
        2 => preceding(year + 1) - preceding(year) - 337,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

impl Day {
    /// Reuse the repository's date validation before reading fixed positions.
    fn parse(raw: &str) -> Result<Self> {
        request::day(&Value::from(raw))?;
        let digits = |s: &str| s.parse().map_err(|_| INVALID);
        Ok(Self {
            year: digits(&raw[..4])?,
            month: digits(&raw[5..7])?,
            date: digits(&raw[8..])?,
        })
    }

    /// Convert to a zero-based day index.
    fn ordinal(self) -> u32 {
        preceding(self.year)
            + (1..self.month).map(|m| length(self.year, m)).sum::<u32>()
            + self.date
            - 1
    }

    /// Invert an index with bounded year search and at most twelve month probes.
    fn at(index: u32) -> Option<Self> {
        if index >= preceding(10000) {
            return None;
        }
        let (mut year, mut end) = (1, 10000);
        while end - year > 1 {
            let middle = (year + end) / 2;
            if preceding(middle) <= index {
                year = middle;
            } else {
                end = middle;
            }
        }
        let mut day = index - preceding(year);
        let mut month = 1;
        while day >= length(year, month) {
            day -= length(year, month);
            month += 1;
        }
        Some(Self {
            year,
            month,
            date: day + 1,
        })
    }

    /// Index January through December contiguously across years.
    fn months(self) -> u32 {
        self.year * 12 + self.month - 1
    }

    /// Advance from the original month, preserving the original day when possible.
    fn monthly(self, after: Self, stride: u32) -> Option<Self> {
        let first = after.months().saturating_sub(self.months()) / stride;
        [first, first + 1].into_iter().find_map(|index| {
            let n = self.months() + index * stride;
            let (year, month) = (n / 12, 1 + n % 12);
            let result = Self {
                year,
                month,
                date: self.date.min(length(year, month)),
            };
            (year <= 9999 && result.ordinal() > after.ordinal()).then_some(result)
        })
    }
}

/// Search the current and next eligible week only, even after decades offline.
fn weekly(start: u32, first: u32, interval: u32, days: &[u32]) -> Option<Day> {
    let monday = start - start % 7;
    let stride = interval * 7;
    let current = monday + (first - monday) / stride * stride;
    [current, current + stride].into_iter().find_map(|week| {
        (0..7)
            .find(|offset| week + offset >= first && days.contains(&(offset + 1)))
            .and_then(|offset| Day::at(week + offset))
    })
}

/// Return the earliest scheduled day strictly after the cursor, never before the anchor.
pub(in crate::meetings) fn next(
    start: &str,
    after: &str,
    frequency: &str,
    interval: u32,
    weekdays: &[u32],
) -> Result<Option<String>> {
    if !(1..=9999).contains(&interval)
        || weekdays.len() > 7
        || weekdays.iter().any(|d| !(1..=7).contains(d))
        || (frequency != "weekly" && !weekdays.is_empty())
    {
        return Err(INVALID);
    }
    let anchor = Day::parse(start)?;
    let cursor = Day::parse(after)?;
    let origin = anchor.ordinal();
    let first = (cursor.ordinal() + 1).max(origin);
    let date = match frequency {
        "daily" => Day::at(origin + (first - origin).div_ceil(interval) * interval),
        "weekly" if weekdays.is_empty() => weekly(origin, first, interval, &[origin % 7 + 1]),
        "weekly" => weekly(origin, first, interval, weekdays),
        "monthly" => anchor.monthly(cursor, interval),
        "yearly" => anchor.monthly(cursor, interval * 12),
        _ => return Err(INVALID),
    };
    Ok(date.map(|d| format!("{:04}-{:02}-{:02}", d.year, d.month, d.date)))
}

/// First selected day on or after the calendar anchor.
pub(super) fn initial(
    start: &str,
    frequency: &str,
    interval: u32,
    weekdays: &[u32],
) -> Result<String> {
    let following = next(start, start, frequency, interval, weekdays)?;
    if weekdays.is_empty() || weekdays.contains(&(Day::parse(start)?.ordinal() % 7 + 1)) {
        return Ok(start.to_owned());
    }
    following.ok_or("invalid_date")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// February must never determine the cadence for March.
    #[test]
    fn month_end() {
        for (year, feb) in [(2027, 28), (2028, 29), (2100, 28), (2400, 29)] {
            let anchor = format!("{year}-01-31");
            let mut cursor = anchor.clone();
            for (month, day) in [(2, feb), (3, 31), (4, 30), (5, 31)] {
                cursor = next(&anchor, &cursor, "monthly", 1, &[]).unwrap().unwrap();
                assert_eq!(cursor, format!("{year}-{month:02}-{day}"));
            }
        }
    }

    /// UTC offset changes have no effect on dates or weekday intervals.
    #[test]
    fn intervals() {
        for (anchor, after, frequency, every, days, want) in [
            (
                "2028-02-29",
                "2031-02-28",
                "yearly",
                1,
                &[][..],
                "2032-02-29",
            ),
            ("2028-01-31", "2028-02-29", "monthly", 2, &[], "2028-03-31"),
            ("2026-03-28", "2026-03-28", "daily", 2, &[], "2026-03-30"),
            ("2026-10-24", "2026-10-24", "weekly", 2, &[], "2026-11-07"),
            (
                "2026-12-16",
                "2026-12-18",
                "weekly",
                2,
                &[5, 1],
                "2026-12-28",
            ),
            (
                "2026-12-16",
                "2026-12-12",
                "weekly",
                2,
                &[5, 1],
                "2026-12-18",
            ),
            ("0001-01-01", "0001-01-01", "weekly", 1, &[3], "0001-01-03"),
        ] {
            assert_eq!(
                next(anchor, after, frequency, every, days)
                    .unwrap()
                    .unwrap(),
                want
            );
        }
        assert_eq!(
            initial("2026-12-16", "weekly", 2, &[1, 5]).unwrap(),
            "2026-12-18"
        );
        assert_eq!(next("9999-12-31", "9999-12-31", "daily", 1, &[]), Ok(None));
        assert_eq!(
            next("9999-12-31", "9999-12-31", "monthly", 1, &[]),
            Ok(None)
        );
    }
}
