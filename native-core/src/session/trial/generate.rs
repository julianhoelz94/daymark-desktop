//! Versioned fictional records. The only inputs are seed, generator version and day.
//! No handles, repository readers, user strings, paths, clock or network are available.

use crate::Result;
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Preserve the version alongside each batch. Change it when generation rules change.
pub(in super::super) const VERSION: u8 = 1;

/// A two-topic graph with an action from a reply and a cross-topic agenda reference.
#[derive(Debug, PartialEq)]
pub(in super::super) struct Graph {
    /// Lowercase random hex chosen by the host or supplied for replay.
    pub seed: String,
    /// Reference day for the meeting.
    pub anchor: String,
    /// Synthetic projects, named independently of existing titles.
    pub topics: [String; 2],
    /// Generated meeting title.
    pub meeting: String,
    /// Synthetic notes for the meeting and resource.
    pub notes: String,
    /// Agenda question that has a reply.
    pub question: String,
    /// Follow-up still awaiting a reply.
    pub pending: String,
    /// Answer containing a fictional name.
    pub reply: String,
    /// Action created from that reply.
    pub action: String,
    /// Work owned by the second topic, referenced by the pending point.
    pub reference: String,
    /// Planned day for the action.
    pub plan: String,
    /// Later deadline, independent of the planned day.
    pub due: String,
}

/// Length of a proleptic Gregorian month, including leap century years.
fn month_length(year: u32, month: u32) -> u32 {
    match month {
        2 if year.is_multiple_of(400) || year.is_multiple_of(4) && !year.is_multiple_of(100) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    }
}

/// Move at most one week. Reject invalid dates and impossible four-digit results.
fn advance(anchor: &str, days: u32) -> Result<String> {
    let bad = "invalid_date";
    if anchor.len() != 10 || !anchor.is_ascii() {
        return Err(bad);
    }
    let mut year: u32 = anchor[..4].parse().map_err(|_| bad)?;
    let mut month: u32 = anchor[5..7].parse().map_err(|_| bad)?;
    let mut day: u32 = anchor[8..].parse().map_err(|_| bad)?;
    let last = month_length(year, month);
    if year == 0 || day == 0 || day > last || anchor != format!("{year:04}-{month:02}-{day:02}") {
        return Err(bad);
    }
    day += days;
    if day > last {
        day -= last;
        month += 1;
        if month == 13 {
            year += 1;
            month = 1;
        }
    }
    if year > 9999 {
        return Err(bad);
    }
    Ok(format!("{year:04}-{month:02}-{day:02}"))
}

/// Combine syllables instead of packaging an example catalogue.
fn name(bytes: &[u8]) -> String {
    let mut result = String::new();
    for pair in bytes[..6].as_chunks::<2>().0 {
        result.push(b"bcdfglmnpstv"[usize::from(pair[0]) % 12] as char);
        result.push(b"aeiou"[usize::from(pair[1]) % 5] as char);
    }
    result[..1].make_ascii_uppercase();
    result
}

/// Generate the complete graph in memory before reviewing the destination.
pub(in super::super) fn generate(seed: String, anchor: String, version: u8) -> Result<Graph> {
    if version != VERSION {
        return Err("unsupported_version");
    }
    if seed.len() != 32
        || !seed
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("invalid_request");
    }
    let digest = Sha256::digest(format!("daymark/{version}/{seed}/{anchor}"));
    let project = name(&digest);
    let place = name(&digest[6..]);
    let person = name(&digest[12..]);
    let count = 2 + digest[18] % 8;
    let plan = advance(&anchor, u32::from(digest[19] % 3 + 1))?;
    let due = advance(&anchor, u32::from(digest[20] % 4 + 4))?;
    Ok(Graph {
        topics: [format!("{project} studio"), format!("{place} garden")],
        meeting: format!("{project} design review"),
        notes: format!("{person} shared {count} layouts for the {place} garden."),
        question: format!("Which layout works best at {place}?"),
        pending: format!("Can we reuse the {project} signs?"),
        reply: format!("{person} suggested layout {} for better shade.", count - 1),
        action: format!("Sketch the new {place} layout"),
        reference: format!("Measure the {place} entrance"),
        plan,
        due,
        seed,
        anchor,
    })
}

impl Graph {
    /// Seeded v4-shaped keys keep fixture links reproducible across independent copies.
    pub fn id(&self, role: &str) -> String {
        let hash = Sha256::digest(format!(
            "daymark/{VERSION}/{}/{}/{role}",
            self.seed, self.anchor
        ));
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&hash[..16]);
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        Uuid::from_bytes(bytes).to_string()
    }
}

/// Keep the replay contract pinned to primitive inputs even in a full host build.
#[cfg(test)]
#[test]
fn generator_replays_across_month_and_year_boundaries() {
    /// Synthetic fixed input for deterministic date coverage.
    const SEED: &str = "c5943359224cc7801efde0c15524a46b";
    let make: fn(String, String, u8) -> Result<Graph> = generate;
    for (anchor, prefix) in [
        ("2026-04-30", "2026-05-"),
        ("2028-02-29", "2028-03-"),
        ("2100-02-28", "2100-03-"),
        ("2026-12-31", "2027-01-"),
    ] {
        let graph = make(SEED.into(), anchor.into(), 1).unwrap();
        assert_eq!(graph, make(SEED.into(), anchor.into(), 1).unwrap());
        assert!(graph.plan.starts_with(prefix) && graph.due > graph.plan);
        assert_ne!(graph.id("action"), graph.id("garden"));
    }
    for invalid in [
        "short",
        "2000-00-01",
        "2026/01/01",
        "2026-02-29",
        "0000-12-31",
        "9999-12-31",
    ] {
        assert_eq!(make(SEED.into(), invalid.into(), 1), Err("invalid_date"));
    }
    assert_eq!(
        make(SEED.into(), "2026-01-01".into(), 2),
        Err("unsupported_version")
    );
    assert_eq!(
        make("untrusted/path".into(), "2026-01-01".into(), 1),
        Err("invalid_request")
    );
}
