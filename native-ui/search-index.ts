/** @file Build a disposable, repository-local text index from one committed desktop snapshot. */
import type { Workspace } from "./bridge";

/** Parent topic for a searchable field, including archive visibility. */
type Topic = Workspace["topics"][number];
/** Meeting context for agenda points, decisions and replies. */
type Meeting = Workspace["meetings"][number];

/** One searchable field and its stable navigation destination. */
export interface Hit {
  id: string;
  field: "topic" | "searchMeeting" | "searchNote" | "searchDecision" | "point" | "reply" | "searchTask";
  topic: Topic;
  body: string;
  meeting?: Meeting;
  focus?: string;
  due?: string;
  plan?: string;
}

/** Fold matching text without changing the displayed record or interpreting punctuation.
 * @param value - Query or committed field.
 * @returns Canonical, case-insensitive comparison text.
 */
function fold(value: string): string {
  return value.trim().normalize("NFC").toLowerCase().replaceAll("ß", "ss");
}

/**
 * Join related snapshot rows by ID. Yield for every row, including intermediate lookups, to
 * avoid scanning a large repository in a single turn of the renderer's event loop.
 * @param data - Validated snapshot for one window or read-only preview.
 * @returns Search fields, with empty yields for lookup-only records.
 */
function* fields(data: Workspace): Generator<Hit | undefined> {
  const topics = new Map<string, Topic>();
  const meetings = new Map<string, Meeting>();
  const points = new Map<string, Meeting>();
  const dates = new Map<string, Workspace["occurrences"][number]>();
  for (const topic of data.topics) {
    topics.set(topic.id, topic);
    yield { id: topic.id, field: "topic", topic, body: topic.title };
  }
  for (const meeting of data.meetings) {
    meetings.set(meeting.id, meeting);
    const parent = { id: meeting.id, topic: topics.get(meeting.topicId)!, meeting };
    yield { ...parent, field: "searchMeeting", body: meeting.title, focus: "meeting-name" };
    if (meeting.note) yield { ...parent, field: "searchNote", body: meeting.note, focus: "note-body" };
    if (meeting.decision)
      yield { ...parent, field: "searchDecision", body: meeting.decision, focus: "decision-body" };
  }
  for (const { id, meetingId, text } of data.points) {
    const meeting = meetings.get(meetingId)!;
    points.set(id, meeting);
    yield {
      id,
      field: "point",
      topic: topics.get(meeting.topicId)!,
      meeting,
      body: text,
      focus: "point-" + id,
    };
  }
  for (const { id, pointId, text } of data.replies) {
    const meeting = points.get(pointId)!;
    yield {
      id,
      field: "reply",
      topic: topics.get(meeting.topicId)!,
      meeting,
      body: text,
      focus: "reply-" + id,
    };
  }
  for (const occurrence of data.occurrences) {
    if (!dates.has(occurrence.taskId)) dates.set(occurrence.taskId, occurrence);
    yield;
  }
  for (const { id, topicId, title } of data.tasks) {
    const occurrence = dates.get(id);
    yield {
      id,
      field: "searchTask",
      topic: topics.get(topicId)!,
      body: title,
      due: occurrence?.due ?? undefined,
      plan: occurrence?.planned[0],
    };
  }
}

/** Keep the normalized text beside its display and navigation context. */
type Entry = { key: string; hit: Hit };

/**
 * Sort by identifier once per snapshot, independent of title or source row order.
 * @param a - Left entry.
 * @param b - Right entry.
 * @returns Sort order, keeping equal fields of the same meeting in display order.
 */
function order(a: Entry, b: Entry): number {
  if (a.hit.id === b.hit.id) return 0;
  return a.hit.id < b.hit.id ? -1 : 1;
}

/** An index is complete or unavailable. Partial results never escape a failed build. */
export class SearchIndex {
  private entries: Entry[] = [];
  private source: Generator<Hit | undefined>;

  /** Start an empty index for one immutable snapshot.
   * @param data - Records from the current host response.
   */
  constructor(data: Workspace) {
    this.source = fields(data);
  }

  /**
   * Advance a bounded batch before yielding to keyboard and other events.
   * @returns Whether every source row has been processed.
   */
  step(): boolean {
    for (let i = 0; i < 512; i++) {
      const row = this.source.next();
      if (row.done) {
        this.entries.sort(order);
        return true;
      }
      if (!row.value) continue;
      if (!row.value.topic) throw Error("missing_topic");
      this.entries.push({ key: fold(row.value.body), hit: row.value });
    }
    return false;
  }

  /**
   * Find literal text without retaining queries on disk.
   * @param query - Current input.
   * @param archived - Whether archived topics and their records participate.
   * @returns Ranked records for just this query.
   */
  find(query: string, archived: boolean): Hit[] {
    const phrase = fold(query);
    if (!phrase) return [];
    // Every group follows the index's ID order, even when every record matches.
    const exact: Hit[] = [];
    const prefix: Hit[] = [];
    const substring: Hit[] = [];
    for (const { key, hit } of this.entries) {
      if (!archived && hit.topic.archived) continue;
      const start = key.indexOf(phrase);
      if (start < 0) continue;
      if (start > 0) substring.push(hit);
      else if (key === phrase) exact.push(hit);
      else prefix.push(hit);
    }
    return exact.concat(prefix, substring);
  }
}
