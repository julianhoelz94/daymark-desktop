/** @file Parse repository-scoped references and index committed sources without following URLs. */
import type { Workspace } from "./bridge";
import { text } from "./labels";

/** All kinds share a namespace with their record ID, including a note and its meeting. */
const kinds = {
  meeting: "mentionMeeting",
  note: "mentionNote",
  point: "mentionPoint",
  reply: "mentionReply",
  task: "mentionTask",
  resource: "mentionResource",
  decision: "mentionDecision",
  inbox: "mentionInbox",
} as const;
/** Supported addresses and source-only fields. */
type Kind = keyof typeof kinds;

/** A target or precise source field in the current repository. */
export interface Place {
  kind: Kind;
  id: string;
  title: string;
  topic: string;
  meeting?: string;
}

/** An untrusted literal is never passed to a URL parser or a navigation API. */
export interface Reference {
  repository: string;
  kind: Kind;
  id: string;
  label: string;
  meeting?: string;
}

/** One read-only index per committed snapshot. Never retain one across repositories. */
interface Index {
  repository: string;
  revision: number;
  places: Map<string, Place>;
  sources: Map<string, Place[]>;
}
const indexes = new WeakMap<Workspace, Index>();
const token =
  /@\[([^\]\r\n]{1,160})\]\(daymark:\/\/([\w-]{1,64})\/(meeting|note|task|point|reply|resource)\/([\w-]{1,64})(?:\/([\w-]{1,64}))?\)/gu;

/**
 * Split recognized references from literal text without interpreting HTML or Markdown.
 * @param value - Plain stored field.
 * @returns Text and structured local tokens in reading order.
 */
export function* parts(value: string): Generator<string | Reference> {
  let offset = 0;
  for (const match of value.matchAll(token)) {
    const [raw, label, repository, kind, id, meeting] = match;
    if (match.index > offset) yield value.slice(offset, match.index);
    yield { label, repository, kind: kind as Kind, id, meeting };
    offset = match.index + raw.length;
  }
  if (offset < value.length) yield value.slice(offset);
}

/**
 * Bound the fallback to one line, independent of target edits or nested cycles.
 * @param title - Displayed title or paragraph.
 * @returns A readable literal that cannot introduce a second destination.
 */
function brief(title: string): string {
  const clean = title.replace(token, "@$1").replaceAll("]", "］").replace(/\s+/gu, " ").trim();
  return Array.from(clean).slice(0, 72).join("");
}

/**
 * Preserve an editable text representation in every existing draft, undo and sync path.
 * @param data - Originating snapshot.
 * @param place - Selected target.
 * @returns A local reference with a saved fallback label.
 */
export function inline(data: Workspace, place: Place): string {
  const parent = place.meeting ? "/" + place.meeting : "";
  return `@[${place.title}](daymark://${data.repositoryId}/${place.kind}/${place.id}${parent})`;
}

/**
 * Include type, topic and a stable discriminator even when names repeat.
 * @param item - Destination or source.
 * @returns A plain text label for discovery and assistive technology.
 */
export function context(item: Place): string {
  return [text(kinds[item.kind]), item.topic, item.id.slice(0, 8)].filter(Boolean).join(" · ");
}

/**
 * Collect each source only once per destination, even if a paragraph links twice.
 * @param index - Current snapshot's reverse index.
 * @param source - Source paragraph or title.
 * @param body - Original saved text.
 */
function scan(index: Index, source: Place, body: string): void {
  if (!body.includes("](daymark://")) return;
  const seen = new Set<string>();
  for (const item of parts(body)) {
    if (typeof item === "string" || item.repository !== index.repository) continue;
    const key = item.kind + "/" + item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const group = index.sources.get(key) ?? [];
    group.push(source);
    index.sources.set(key, group);
  }
}

/**
 * Resolve every topic and parent by identity. No attachment reads are necessary.
 * @param data - Current snapshot, including any filed Inbox text.
 * @returns Local index with stable, typed source and target addresses.
 */
function build(data: Workspace): Index {
  const index: Index = {
    repository: data.repositoryId,
    revision: data.revision,
    places: new Map(),
    sources: new Map(),
  };
  const topics = new Map(data.topics.map((t) => [t.id, t.title]));
  const parents = new Map(data.points.map((p) => [p.id, p.meetingId]));
  const owners = new Map(data.meetings.map((m) => [m.id, m.topicId]));
  /** Index one record. @param item - Typed source. @param body - Full searchable text. */
  function add(item: Place, body = item.title) {
    item.title = brief(item.title);
    index.places.set(item.kind + "/" + item.id, item);
    scan(index, item, body);
  }
  for (const { id, title, topicId, note, decision } of data.meetings) {
    const topic = topics.get(topicId)!;
    add({ kind: "meeting", id, title, topic });
    if (note) add({ kind: "note", id, title, topic }, note);
    if (decision) add({ kind: "decision", id, title, topic }, decision);
  }
  for (const { id, text, meetingId } of data.points)
    add({
      kind: "point",
      id,
      title: text,
      topic: topics.get(owners.get(meetingId)!)!,
      meeting: meetingId,
    });
  for (const { id, text, pointId } of data.replies) {
    const meeting = parents.get(pointId)!;
    add({ kind: "reply", id, title: text, topic: topics.get(owners.get(meeting)!)!, meeting });
  }
  for (const { id, title, topicId } of data.tasks)
    add({ kind: "task", id, title, topic: topics.get(topicId)! });
  for (const { id, title, topicId } of data.workflows?.resources?.items ?? [])
    add({ kind: "resource", id, title, topic: topics.get(topicId)! }, "");
  for (const row of data.workflows?.inbox?.items ?? []) {
    if (!row.filedKind) add({ kind: "inbox", id: row.id, title: row.body, topic: "" });
    const resource = index.places.get("resource/" + row.filedId);
    if (row.filedKind === "resource" && resource) scan(index, resource, row.body);
  }
  return index;
}

/**
 * Use the exact snapshot, never a global active-file lookup.
 * @param data - Committed workspace.
 * @returns This revision's reference index.
 */
export function catalog(data: Workspace): Index {
  const old = indexes.get(data);
  if (old?.repository === data.repositoryId && old.revision === data.revision) return old;
  const index = build(data);
  indexes.set(data, index);
  return index;
}

/**
 * Fail closed when text is copied between repositories, including identical record IDs.
 * @param data - File being displayed.
 * @param ref - Untrusted parsed text.
 * @returns A matching destination, when present.
 */
export function lookup(data: Workspace, ref: Reference): Place | undefined {
  if (ref.repository !== data.repositoryId) return;
  return catalog(data).places.get(ref.kind + "/" + ref.id);
}

/**
 * Collapse links for navigation controls which cannot contain nested buttons.
 * @param data - File being displayed.
 * @param value - Original field.
 * @returns Text with current labels or saved fallbacks.
 */
export function mentionText(data: Workspace, value: string): string {
  if (!value.includes("](daymark://")) return value;
  return Array.from(parts(value), (part) =>
    typeof part === "string" ? part : "@" + (lookup(data, part)?.title ?? part.label),
  ).join("");
}
