/** @file Navigate by stable IDs and send meeting and planning changes through the local host. */
import { bindAttachment } from "./attachment";
import { type Workspace } from "./bridge";
import { dateField, isoDay } from "./date-field";
import { Plan } from "./plan";
import { Drafts } from "./drafts";
import { element } from "./elements";
import { calendarDay, label, text } from "./labels";

/** A detail page within the selected topic. */
type View = "meeting" | "action" | "new-meeting" | "new-task";
/** Minimal list row for both meetings and tasks. */
type Row = { id: string; title: string };

/**
 * Build a keyboard accessible list without treating user text as HTML.
 * @param id - Navigation or linked-action list.
 * @param rows - Ordered records for the selected topic.
 * @param selected - Current detail record.
 * @param choose - Select the exact record, even when titles match.
 */
function list(id: string, rows: Row[], selected: string, choose: (key: string) => void): void {
  const area = element(id);
  for (const row of rows) {
    const button = document.createElement("button");
    button.dataset.id = row.id;
    button.textContent = row.title;
    if (row.id === selected) button.setAttribute("aria-current", "true");
    button.onclick = () => choose(row.id);
    area.append(button);
  }
}

/**
 * Store the stable record identity with its displayed text.
 * @param id - Display element.
 * @param key - Record identifier, or an empty string for missing content.
 * @param value - Untrusted record text or localized empty state.
 */
function record(id: string, key: string, value: string): void {
  const node = element(id);
  node.dataset.id = key;
  node.textContent = value;
}

/** One window's selected topic, detail record, saved data and drafts. */
export class Editor {
  readonly drafts: Drafts;
  private plan = new Plan();
  topic: string;
  selected = "";
  view: View = "new-meeting";

  /**
   * Open the first topic, if present, with a reversible path back to the navigation list.
   * @param data - Validated snapshot.
   * @param paint - Replace the page after navigation or a successful write.
   */
  constructor(
    data: Workspace,
    private paint: (focus?: string) => void,
  ) {
    this.drafts = new Drafts(data);
    this.topic = data.topics[0]?.id ?? "";
    this.first();
  }

  /** Select the first saved item on open or topic change, otherwise start a meeting. */
  private first(): void {
    const data = this.drafts.data;
    const meeting = data.meetings.find((item) => item.topicId === this.topic);
    const task = data.tasks.find((item) => item.topicId === this.topic);
    this.view = meeting ? "meeting" : task ? "action" : "new-meeting";
    this.selected = meeting?.id ?? task?.id ?? "";
  }

  /**
   * Show a saved record or draft.
   * @param view - Page appropriate to the selected record.
   * @param id - Record ID for saved items.
   * @param focus - Optional explicit keyboard destination.
   */
  private show(view: View, id = "", focus?: string): void {
    this.view = view;
    this.selected = id;
    this.paint(focus);
  }

  /** Render the current topic and records. @returns Default keyboard destination. */
  render(): string {
    const data = this.drafts.data;
    if (!this.topic && data.topics.length) {
      this.topic = data.topics[0].id;
      this.first();
    }
    const choose = element<HTMLSelectElement>("topics");
    for (const topic of data.topics) choose.add(new Option(topic.title, topic.id));
    choose.value = this.topic;
    choose.onchange = () => {
      this.topic = choose.value;
      this.first();
      this.paint();
    };
    element("topic-selector").hidden = !this.topic;
    element("topic-form").hidden = !data.writable;
    element("navigation").hidden = !this.topic;
    this.drafts.bind(
      "topic-form",
      "",
      (v) => ({ kind: "topic", title: v.topic }),
      (result) => {
        this.topic = result.topics.at(-1)!.id;
        this.first();
      },
      this.paint,
    );
    if (!this.topic) return this.empty(data.writable ? "getStarted" : "noTopics");
    this.navigation();
    if (this.view === "meeting") return this.meeting();
    if (this.view === "action") return this.action();
    if (!data.writable) return this.empty("empty");
    if (this.view === "new-task") return this.taskForm();
    return this.meetingForm();
  }

  /**
   * Explain an empty repository without inserting sample records.
   * @param key - Localized instruction for the current access mode.
   * @returns First usable field or empty-state title.
   */
  private empty(key: "getStarted" | "empty" | "noTopics"): string {
    element("empty-topic").hidden = false;
    label(element("empty-title"), key);
    element("empty-hint").hidden = key !== "getStarted";
    return key === "getStarted" ? "topic" : "empty-title";
  }

  /** Scope navigation to the current topic. */
  private navigation(): void {
    const data = this.drafts.data;
    for (const view of ["new-meeting", "new-task"] as const) {
      element(view).hidden = !data.writable;
      element(view).onclick = () => this.show(view);
    }
    const meetings = data.meetings.filter((row) => row.topicId === this.topic);
    const tasks = data.tasks.filter((row) => row.topicId === this.topic);
    list("meetings", meetings, this.selected, (id) => this.show("meeting", id));
    list("actions", tasks, this.selected, (id) => this.show("action", id));
  }

  /** Capture the meeting without requiring a task. @returns Title field ID. */
  private meetingForm(): string {
    element("meeting-form").hidden = false;
    this.drafts.bind(
      "meeting-form",
      this.topic,
      (v) => {
        if (v.reply && !v.point.trim()) throw Error("missingPoint");
        const point = v.point ? { text: v.point, reply: v.reply || undefined } : undefined;
        return { kind: "capture", topicId: this.topic, meeting: v.meeting, point };
      },
      (result) => {
        this.selected = result.meetings.at(-1)!.id;
        this.view = "meeting";
      },
      this.paint,
    );
    return "meeting";
  }

  /** Render the point, exact reply and links for this meeting. @returns Keyboard destination. */
  private meeting(): string {
    const data = this.drafts.data;
    const meeting = data.meetings.find((item) => item.id === this.selected)!;
    const point = data.points.find((item) => item.meetingId === meeting.id);
    const reply = data.replies.find((item) => item.pointId === point?.id);
    element("meeting-view").hidden = false;
    record("meeting-name", meeting.id, meeting.title);
    element("rename-form").hidden = !data.writable;
    element<HTMLInputElement>("rename").value = meeting.title;
    this.drafts.bind(
      "rename-form",
      meeting.id,
      (v) => ({ kind: "rename", title: v.rename, meetingId: meeting.id }),
      () => {},
      this.paint,
    );
    element("saved-point").textContent = point?.text ?? text("noPoint");
    record("saved-reply", reply?.id ?? "", reply?.text ?? text("noReply"));
    const linked = data.links.filter((link) => link.kind === "action" && link.meetingId === meeting.id);
    const tasks = data.tasks.filter((task) => linked.some((link) => link.taskId === task.id));
    element("links").hidden = !tasks.length;
    list("linked-actions", tasks, "", (id) => this.show("action", id));
    if (reply && data.writable) return this.taskForm(reply.id);
    return "meeting-name";
  }

  /**
   * Add an ordinary task or a task linked to the saved meeting reply.
   * @param replyId - Exact reply identity when creating an action.
   * @returns Task title field ID.
   */
  private taskForm(replyId?: string): string {
    element("action-form").hidden = false;
    if (replyId) bindAttachment(this.drafts, replyId);
    dateField("plan", "plan");
    dateField("deadline", "deadline");
    label(element("action-heading"), replyId ? "fromReply" : "newTask");
    label(element("save-action"), replyId ? "saveAction" : "saveTask");
    this.drafts.bind(
      "action-form",
      replyId ?? this.topic,
      (v) => {
        const action = {
          title: v.task,
          planned: v.plan ? [isoDay(v.plan)] : [],
          due: v.deadline ? isoDay(v.deadline) : null,
        };
        return replyId
          ? {
              kind: "addAction",
              meetingId: this.selected,
              replyId,
              action,
              imagePng: this.drafts.image(replyId),
            }
          : { kind: "task", topicId: this.topic, action };
      },
      (result) => {
        if (replyId) this.drafts.stage(replyId);
        this.view = "action";
        this.selected = result.tasks.at(-1)!.id;
      },
      this.paint,
    );
    return "task";
  }

  /** Show the plan and an independent deadline, preserving the source reply link. @returns Task heading ID. */
  private action(): string {
    const data = this.drafts.data;
    const task = data.tasks.find((item) => item.id === this.selected)!;
    const occurrence = data.occurrences.find((item) => item.taskId === task.id)!;
    const link = data.links.find((item) => item.kind === "action" && item.taskId === task.id);
    element("action-view").hidden = false;
    record("action-name", task.id, task.title);
    record(
      "planned-days",
      occurrence.id,
      occurrence.planned.map(calendarDay).join(", ") || text("unscheduled"),
    );
    element("due-date").textContent = occurrence.due ? calendarDay(occurrence.due) : text("noDeadline");
    element("move-form").hidden = !occurrence.planned.length || !data.writable;
    dateField("move-to", "moveTo");
    const selector = element<HTMLSelectElement>("move-from");
    for (const date of occurrence.planned) selector.add(new Option(calendarDay(date), date));
    this.drafts.bind(
      "move-form",
      occurrence.id,
      (v) => ({
        kind: "move",
        taskId: task.id,
        occurrenceId: occurrence.id,
        from: v["move-from"],
        to: isoDay(v["move-to"]),
      }),
      (saved) => this.plan.remember(occurrence, saved.revision),
      this.paint,
    );
    if (data.writable && occurrence.planned.length) this.plan.mount(occurrence, data.revision);
    const image = data.images?.find((item) => item.taskId === task.id);
    if (image) {
      element("image-details").hidden = false;
      element("image-hash").textContent = image.hash;
      element("image-size").textContent = text("imageSize", { size: image.size });
    }
    element("source-reply").hidden = !link;
    if (link) {
      label(element("source-reply"), link.replyId ? "source" : "sourceMeeting");
      element("source-reply").onclick = () =>
        this.show("meeting", link.meetingId, link.replyId ? "saved-reply" : "meeting-name");
    }
    return "action-name";
  }
}
