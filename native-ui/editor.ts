/** @file Navigate by stable IDs and send meeting and planning changes through the local host. */
import { mountInbox } from "./inbox";
import { mount as mentions } from "./mention";
import { mount as health } from "./health";
import { mount as migrate } from "./migrate";
import { mount as reconcile } from "./reconcile";
import { mount as remote } from "./remote";
import { mount as hosted } from "./hosted";
import { mount as protection } from "./protection";
import { renderViews } from "./views";
import { mount as views } from "./views";
import { mount as timebook } from "./timebook";
import { mount as sessionbook } from "./sessionbook";
import { mount as taskflow } from "./taskflow";
import { mount as resources } from "./resources";
import { mount as timeline } from "./timeline";
import { mount as planner } from "./planner";
import { bindAttachment } from "./attachment";
import { type Workspace } from "./bridge";
import { dateField, isoDay } from "./date-field";
import { Plan } from "./plan";
import { Drafts } from "./drafts";
import { element } from "./elements";
import { calendarDay, label, text } from "./labels";

import { orphan } from "./orphan";
import { destinationField } from "./topics";
import { meetingForm, meeting, focusReply } from "./agenda";
import { week, editWeek, restorePlan, type CalendarState } from "./week";
import { Sidebar } from "./sidebar";
/** Alternative projections share the same calendar selection. */
type Projection = "board" | "today" | "month" | "goals" | "review";
/** The selected tab remembers its view independently of its topic filter. */
type View = Projection | "meeting" | "action" | "new-meeting" | "new-task" | "week";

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
  /** A mounted document can defer navigation until its active paragraph commits. */
  saveBeforeNavigation?: (resume: () => void) => boolean;
  private plan = new Plan();
  private sidebar = new Sidebar();
  topic: string;
  reply = "";
  writing = "";
  continuing = "";
  rearm = "";
  actionReply = "";
  calendar: CalendarState = { anchor: "", workdays: false };
  selected = "";
  view: View = "new-meeting";

  /**
   * Open the first topic, if present, with a reversible path back to the navigation list.
   * @param data - Validated snapshot.
   * @param paint - Replace the page after navigation or a successful write.
   */
  constructor(
    data: Workspace,
    readonly paint: (focus?: string) => void,
  ) {
    this.drafts = new Drafts(data);
    this.topic = data.topics.find((t) => !t.archived)?.id ?? data.topics[0]?.id ?? "";
    this.first();
  }

  /** Select the first saved item on open or topic change, otherwise start a meeting. */
  private first(): void {
    const data = this.drafts.data;
    const visible = new Set(
      data.topics
        .filter((t) => (this.topic === "*" ? !t.archived : t.id === this.topic))
        .map((t) => t.id),
    );
    const meeting = data.meetings.find((item) => visible.has(item.topicId));
    const task = data.tasks.find((item) => visible.has(item.topicId));
    this.view = meeting ? "meeting" : task ? "action" : "new-meeting";
    this.selected = meeting?.id ?? task?.id ?? "";
  }

  /**
   * Show a saved record or draft.
   * @param view - Page appropriate to the selected record.
   * @param id - Record ID for saved items.
   * @param focus - Optional explicit keyboard destination.
   */
  show(view: View, id = "", focus?: string): void {
    this.writing = "";
    this.actionReply = "";
    this.view = view;
    this.selected = id;
    this.paint(focus);
  }

  /** Change a filter without losing the open week. @param id - Topic ID or all active topics. */
  filterTopic(id: string): void {
    if (this.view !== "week" && !this.projected()) return this.chooseTopic(id);
    this.topic = id;
    this.calendar.card = undefined;
    this.paint();
  }

  /** Switch the list without changing an item's owner. @param id - Topic or combined filter. */
  chooseTopic(id: string): void {
    if (this.saveBeforeNavigation?.(() => this.chooseTopic(id))) return;
    this.writing = "";
    this.actionReply = "";
    this.topic = id;
    this.reply = "";
    this.first();
    this.paint();
  }

  /**
   * Resolve a stable reference, switching filters only if the owner was outside the current view.
   * @param view - Detail type.
   * @param id - Saved item.
   * @param focus - Exact field, point or reply if requested.
   */
  openRecord(view: "meeting" | "action", id: string, focus?: string): void {
    const data = this.drafts.data;
    if (this.saveBeforeNavigation?.(() => this.openRecord(view, id, focus))) return;
    const record = (view === "meeting" ? data.meetings : data.tasks).find((r) => r.id === id);
    if (!record) return;
    if (this.topic !== "*" || data.topics.find((t) => t.id === record.topicId)?.archived)
      this.topic = record.topicId;
    if (focus?.startsWith("reply-")) this.reply = focus.slice(6);
    this.show(view, id, focus);
  }

  /** Return a valid default for creation. @returns Writable owner ID, or empty when unavailable. */
  destination(): string {
    return (
      this.drafts.data.topics.find((t) => !t.archived && (this.topic === "*" || t.id === this.topic))
        ?.id ?? ""
    );
  }

  /** Repair obsolete selections after a refresh, never erasing the corresponding draft. */
  private reconcile(): void {
    const data = this.drafts.data;
    if (this.topic !== "*" && !data.topics.some((t) => t.id === this.topic)) {
      this.topic = data.topics[0]?.id ?? "";
      this.first();
    }
    if (this.view === "action" && !data.tasks.some((t) => t.id === this.selected)) this.first();
    if (this.view === "meeting" && !data.meetings.some((m) => m.id === this.selected)) this.first();
  }

  /** Render the current topic and records. @returns Default keyboard destination. */
  render(): string {
    const focus = this.page();
    if (this.drafts.data.workflows) {
      for (const mount of [views, timebook, sessionbook, taskflow, resources, timeline, planner])
        mount(this);
      // Older hosts have no local transfer capabilities. Never probe them with new commands.
      if (this.drafts.data.protected !== undefined)
        for (const mount of [health, migrate, reconcile, remote, hosted, protection]) mount(this);
    }
    mountInbox(this);
    mentions(this);
    return focus;
  }

  /** Is a shared projection active? @returns Whether to keep the current date and layout. */
  private projected(): boolean {
    return ["board", "today", "month", "goals", "review"].includes(this.view);
  }

  /** Mount a fresh page before adding workflow controls. @returns Default focus target. */
  private page(): string {
    const data = this.drafts.data;
    this.saveBeforeNavigation = undefined;
    this.reconcile();
    orphan(this);
    this.sidebar.render(this);
    element("detail").hidden = this.view === "week" || this.projected();
    if (this.projected()) {
      element("views").hidden = false;
      return renderViews(this);
    }
    if (this.view === "week") return week(this);
    if (!this.topic) return this.empty(data.writable ? "getStarted" : "noTopics");
    if (this.view === "meeting") return meeting(this);
    if (this.view === "action") return this.action();
    if (!data.writable || !this.destination()) return this.empty("empty");
    if (this.view === "new-task") return this.taskForm();
    destinationField(this, "meeting");
    return meetingForm(this);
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

  /**
   * Add an ordinary task or a task linked to the saved meeting reply.
   * @param replyId - Exact reply identity when creating an action.
   * @returns Task title field ID.
   */
  taskForm(replyId?: string): string {
    if (replyId) {
      const current = this.drafts.data;
      const owner = current.meetings.find((m) => m.id === this.selected)?.topicId;
      if (current.topics.find((t) => t.id === owner)?.archived) return "meeting-name";
    } else destinationField(this, "task");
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
          : { kind: "task", topicId: v["task-destination"] || this.destination(), action };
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
    const occurrences = data.occurrences.filter((o) => o.taskId === task.id);
    const occurrence =
      occurrences.find((o) => o.id === this.calendar.occurrence) ??
      occurrences.find((o) => !["completed", "not_relevant"].includes(o.status ?? "todo")) ??
      occurrences[0];
    const link = data.links.find(
      (item) =>
        item.kind === "action" &&
        item.taskId === task.id &&
        data.meetings.some((m) => m.id === item.meetingId) &&
        (!item.replyId || data.replies.some((r) => r.id === item.replyId)),
    );
    element("action-view").hidden = false;
    record("action-name", task.id, task.title);
    if (!occurrence) return "action-name";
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
    if (data.writable && occurrence.planned.length)
      this.plan.mount(occurrence, data.revision, (from) => restorePlan(this, occurrence, from));
    editWeek(this, occurrence);
    const image = data.images?.find((item) => item.taskId === task.id);
    if (image) {
      element("image-details").hidden = false;
      element("image-hash").textContent = image.hash;
      element("image-size").textContent = text("imageSize", { size: image.size });
    }
    element("source-reply").hidden = !link;
    if (link) {
      label(element("source-reply"), link.replyId ? "source" : "sourceMeeting");
      element("source-reply").onclick = () => {
        this.reply = link.replyId ?? "";
        this.openRecord(
          "meeting",
          link.meetingId,
          link.replyId ? focusReply(data, link.replyId) : "meeting-name",
        );
      };
    }
    return "action-name";
  }
}
