//! Decode v1 data without consulting storage. Only normalized writes reach the receipt lookup.

use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use uuid::{Uuid, Variant, Version};

/// Malformed inputs never include raw draft content in an error.
const INVALID: &str = "invalid_request";

/// Reads never reserve a mutation ID.
pub(super) enum Command<'a> {
    /// A snapshot with an optional freshness requirement.
    Read(Option<i64>),
    /// Inspect one stored version without advancing the current head.
    Timeline(i64, &'a Value),
    /// A complete, normalized mutation.
    Write(Write<'a>),
}

/// A successful receipt compares the entire intent, including its initial revision.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Write<'a> {
    /// Wire version stored alongside the request for future migrations.
    version: u8,
    /// Stable throughout retries of the same intent.
    pub mutation_id: &'a str,
    /// Revision seen by the caller when starting the edit.
    pub expected_revision: i64,
    /// A closed set of command-specific fields.
    #[serde(flatten)]
    pub operation: Operation<'a>,
}

/// Only a validated operation can request record changes.
#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Operation<'a> {
    /// A closed set of transaction-scoped workflow edits.
    Workflow {
        /// Domain owning the validated edit.
        feature: &'a str,
        /// Operation details checked by its domain.
        edit: &'a Value,
    },
    /// Edit one topic by stable identity.
    ManageTopic {
        /// Closed, typed fields for the requested change.
        edit: super::topics::Edit,
    },
    /// Keyboard meeting commands.
    Agenda {
        /// Validated by the meeting service.
        edit: &'a Value,
    },
    /// Week calendar commands.
    Week {
        /// Validated before any write.
        edit: &'a Value,
    },
    /// Create a topic.
    Topic {
        /// User-visible topic name.
        title: &'a str,
    },
    /// Save a meeting with optional notes or a new linked action.
    Capture {
        /// Owning topic in this repository.
        topic_id: &'a str,
        /// Display title, independent of meeting identity.
        meeting: &'a str,
        /// One optional discussion point.
        #[serde(skip_serializing_if = "Option::is_none")]
        point: Option<Point<'a>>,
        /// Work originating in this meeting.
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<Action<'a>>,
    },
    /// Change the title without replacing any identities.
    Rename {
        /// Exact meeting to rename.
        meeting_id: &'a str,
        /// Replacement title.
        title: &'a str,
    },
    /// Create an action from an already saved reply.
    AddAction {
        /// Meeting currently displayed by the caller.
        meeting_id: &'a str,
        /// Reply which must belong to that meeting.
        reply_id: &'a str,
        /// Task details. The meeting supplies the topic.
        action: Action<'a>,
        /// A receipt retains only the hash of an optional, bounded clipboard payload.
        #[serde(rename = "imageSha256", skip_serializing_if = "Option::is_none")]
        image: Option<Image>,
    },
    /// Create ordinary work without an automatic link.
    Task {
        /// Owning topic.
        topic_id: &'a str,
        /// Task details.
        action: Action<'a>,
    },
    /// Change one planned day without touching the deadline.
    Move {
        /// Task which owns this occurrence.
        task_id: &'a str,
        /// Exact occurrence to move.
        occurrence_id: &'a str,
        /// Required existing assignment.
        from: &'a str,
        /// Requested day.
        to: &'a str,
    },
}

/// A discussion can refer to an existing task independently of an action it produces.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Point<'a> {
    /// Discussion text.
    pub text: &'a str,
    /// Optional response, preserving internal line breaks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<&'a str>,
    /// A task to discuss.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agenda_task_id: Option<&'a str>,
}

/// Task details with explicit defaults for deterministic retries.
#[derive(Serialize)]
pub(super) struct Action<'a> {
    /// User-entered task title.
    pub title: &'a str,
    /// Unique assignments sorted in calendar order.
    pub planned: BTreeSet<&'a str>,
    /// Independent deadline.
    pub due: Option<&'a str>,
}

/// Opaque clipboard bytes. The base64 string, file names and paths never enter receipts.
#[derive(Serialize)]
#[serde(transparent)]
pub(super) struct Image {
    /// Hex SHA-256 used for replay comparison and local blob deduplication.
    pub hash: String,
    /// Bounded PNG data for the storage layer only.
    #[serde(skip)]
    pub bytes: Vec<u8>,
}

/// Check the encoded bound before allocating bytes and the exact size after base64
/// decoding. A signature and minimum framing length identify a candidate, not validity.
/// The service never decompresses, parses or displays the image.
pub(super) fn image(value: &Value) -> Result<Image> {
    /// Limit a single attachment to one MiB before any storage access.
    const LIMIT: usize = 1 << 20;
    let encoded = value.as_str().ok_or(INVALID)?;
    if encoded.len() > LIMIT.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
    // Even an empty payload needs a signature, IHDR, IDAT and IEND framing.
    if !(57..=LIMIT).contains(&bytes.len()) || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(INVALID);
    }
    let hash = format!("{:x}", Sha256::digest(&bytes));
    Ok(Image { hash, bytes })
}

/// Accept exactly the integers that a JavaScript client can represent safely.
fn integer(value: &Value) -> Result<i64> {
    let number = value.as_f64().ok_or(INVALID)?;
    if number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0 {
        return Err(INVALID);
    }
    Ok(number as i64)
}

/// Only nonnegative values name a repository revision.
fn revision(value: &Value) -> Result<i64> {
    let n = integer(value)?;
    if n < 0 {
        return Err(INVALID);
    }
    Ok(n)
}

/// Defer record ownership checks until after the replay and revision checks.
pub(super) fn id(value: &Value) -> Result<&str> {
    let raw = value.as_str().ok_or(INVALID)?;
    let parsed = Uuid::parse_str(raw).map_err(|_| INVALID)?;
    if parsed.get_version() != Some(Version::Random)
        || parsed.get_variant() != Variant::RFC4122
        || parsed.to_string() != raw
    {
        return Err(INVALID);
    }
    Ok(raw)
}

/// Match JavaScript trim, including BOM and excluding the next-line control code.
pub(super) fn text(value: &Value) -> Result<&str> {
    let raw = value.as_str().ok_or(INVALID)?;
    let trimmed =
        raw.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    if trimmed.is_empty() {
        return Err(INVALID);
    }
    Ok(trimmed)
}

/// Reject non-ASCII digits and signs even if a number parser would accept them.
fn digits(bytes: &[u8]) -> Result<u32> {
    if !bytes.iter().all(u8::is_ascii_digit) {
        return Err("invalid_date");
    }
    Ok(bytes.iter().fold(0, |n, d| n * 10 + u32::from(d - b'0')))
}

/// Validate a proleptic Gregorian day without any clock or time-zone conversion.
pub(crate) fn day(value: &Value) -> Result<&str> {
    let raw = value.as_str().ok_or(INVALID)?;
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err("invalid_date");
    }
    let year = digits(&bytes[..4])?;
    let month = digits(&bytes[5..7])?;
    let date = digits(&bytes[8..])?;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    if year == 0 || date == 0 || date > last {
        return Err("invalid_date");
    }
    Ok(raw)
}

/// Reject unknown keys at every level, including repository or path overrides.
pub(super) fn only(object: &Value, common: &[&str], fields: &[&str]) -> Result<()> {
    let keys = object.as_object().ok_or(INVALID)?.keys();
    for key in keys {
        if !common.contains(&key.as_str()) && !fields.contains(&key.as_str()) {
            return Err(INVALID);
        }
    }
    Ok(())
}

/// Missing optional fields are distinct from explicitly invalid nulls.
fn point(value: &Value) -> Result<Point<'_>> {
    only(value, &[], &["text", "reply", "agendaTaskId"])?;
    Ok(Point {
        text: text(&value["text"])?,
        reply: value.get("reply").map(text).transpose()?,
        agenda_task_id: value.get("agendaTaskId").map(id).transpose()?,
    })
}

/// Canonicalize omission, duplicates and input order for later receipt comparison.
pub(super) fn action(value: &Value) -> Result<Action<'_>> {
    only(value, &[], &["title", "planned", "due"])?;
    let mut planned = BTreeSet::new();
    if let Some(days) = value.get("planned") {
        for date in days.as_array().ok_or(INVALID)? {
            planned.insert(day(date)?);
        }
    }
    Ok(Action {
        title: text(&value["title"])?,
        planned,
        due: match &value["due"] {
            Value::Null => None,
            date => Some(day(date)?),
        },
    })
}

/// Decode a write using command-specific required and optional fields.
fn operation<'a>(kind: &str, input: &'a Value) -> Result<Operation<'a>> {
    let fields = |names: &[&str]| {
        only(
            input,
            &["version", "kind", "mutationId", "expectedRevision"],
            names,
        )
    };
    Ok(match kind {
        "workflow" => {
            fields(&["feature", "edit"])?;
            Operation::Workflow {
                feature: input["feature"].as_str().ok_or(INVALID)?,
                edit: &input["edit"],
            }
        }
        "manageTopic" => {
            fields(&["edit"])?;
            Operation::ManageTopic {
                edit: serde_json::from_value(input["edit"].clone()).map_err(|_| INVALID)?,
            }
        }
        "agenda" => {
            fields(&["edit"])?;
            Operation::Agenda {
                edit: &input["edit"],
            }
        }
        "week" => {
            fields(&["edit"])?;
            Operation::Week {
                edit: &input["edit"],
            }
        }
        "topic" => {
            fields(&["title"])?;
            Operation::Topic {
                title: text(&input["title"])?,
            }
        }
        "capture" => {
            fields(&["topicId", "meeting", "point", "action"])?;
            Operation::Capture {
                topic_id: id(&input["topicId"])?,
                meeting: text(&input["meeting"])?,
                point: input.get("point").map(point).transpose()?,
                action: input.get("action").map(action).transpose()?,
            }
        }
        "rename" => {
            fields(&["meetingId", "title"])?;
            Operation::Rename {
                meeting_id: id(&input["meetingId"])?,
                title: text(&input["title"])?,
            }
        }
        "addAction" => {
            fields(&["meetingId", "replyId", "action", "imagePng"])?;
            Operation::AddAction {
                meeting_id: id(&input["meetingId"])?,
                reply_id: id(&input["replyId"])?,
                action: action(&input["action"])?,
                image: input.get("imagePng").map(image).transpose()?,
            }
        }
        "task" => {
            fields(&["topicId", "action"])?;
            Operation::Task {
                topic_id: id(&input["topicId"])?,
                action: action(&input["action"])?,
            }
        }
        "move" => {
            fields(&["taskId", "occurrenceId", "from", "to"])?;
            Operation::Move {
                task_id: id(&input["taskId"])?,
                occurrence_id: id(&input["occurrenceId"])?,
                from: day(&input["from"])?,
                to: day(&input["to"])?,
            }
        }
        _ => return Err("unknown_command"),
    })
}

/// Decode an untrusted JSON request before starting any transaction.
pub(super) fn decode(input: &Value) -> Result<Command<'_>> {
    if integer(&input["version"])? != 1 {
        return Err("unsupported_version");
    }
    let kind = input["kind"].as_str().ok_or(INVALID)?;
    if kind == "timelineReview" {
        only(input, &["query", "expectedRevision"], &["kind", "version"])?;
        return Ok(Command::Timeline(
            revision(&input["expectedRevision"])?,
            &input["query"],
        ));
    }
    if kind == "read" {
        only(input, &[], &["version", "kind", "expectedRevision"])?;
        return Ok(Command::Read(
            input.get("expectedRevision").map(revision).transpose()?,
        ));
    }
    Ok(Command::Write(Write {
        version: 1,
        operation: operation(kind, input)?,
        mutation_id: id(&input["mutationId"])?,
        expected_revision: revision(&input["expectedRevision"])?,
    }))
}
