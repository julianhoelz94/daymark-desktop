/** @file Bind the local repository toolbar and isolate verified previews from writable views. */
import { activity } from "./activity";
import { reports } from "./reports";
import { portable } from "./portable";
import { button } from "./week-controls";
import { organizeFiles } from "./file-menu";
import { send, type Preview, type Workspace } from "./bridge";
import { tabs, hasDrafts, discardTabs, disposeTabs } from "./tabs";
import { trial } from "./trial";
import { schedule } from "./schedule";
import { Editor } from "./editor";
import { click, element, run, status, workspace } from "./elements";
import { count, dateTime, label, text, type Label } from "./labels";

/**
 * Render one repository's committed identity, revision and active topic.
 * @param editor - Selection and drafts for this view.
 * @returns Default keyboard destination.
 */
function draw(editor: Editor): string {
  workspace();
  const data = editor.drafts.data;
  element("file-name").textContent = data.fileName;
  element("file-name").dataset.id = data.repositoryId;
  label(element("mode"), data.writable ? "mode" : "readOnly");
  element("mode").hidden = data.writable;
  element("revision").textContent = text("revision", { number: data.revision });
  element("summary").textContent = text("summary", {
    meetings: count("meetings", data.meetings.length),
    actions: count("actions", data.tasks.length),
  });
  return editor.render();
}

/**
 * Require a deliberate second activation for a destructive action. Keep the original data until success.
 * @param action - Specific risk to describe.
 * @param accept - Host operation to perform after confirmation.
 */
function confirm(action: "close" | "copy" | "replace", accept: () => Promise<void>): void {
  const area = element("confirmation");
  area.hidden = false;
  label(element("warning"), `${action}Warning`);
  label(
    element("confirm-replace"),
    action === "replace" ? "confirmReplace" : action === "close" ? "confirmClose" : "confirmCopy",
  );
  element("cancel").focus();
  click("confirm-replace", accept);
  element("cancel").onclick = () => {
    area.hidden = true;
  };
}

/**
 * Bind local file operations and preserve drafts across refresh and preview.
 * @param data - Validated snapshot chosen by this window.
 * @param home - Return to the startup picker after a successful close.
 */
export function openRepository(data: Workspace, home: () => void): void {
  const editor = new Editor(data, paint);
  /** Close the host handle before returning to the picker. */
  async function close(): Promise<void> {
    await discardTabs(editor);
    await send({ kind: "close" });
    disposeTabs(editor);
    home();
  }
  /**
   * Rebuild the editor from committed data and the window's current drafts.
   * @param focus - Override the default focus after following a link.
   */
  function paint(focus?: string): void {
    const first = draw(editor);
    tabs(editor);
    trial(editor, (next) => openRepository(next, home));
    const active = editor.drafts.data;
    if (active.writable && !active.trial) schedule(editor);
    reviewTools(editor);
    organizeFiles();
    click("refresh", async () => {
      await editor.drafts.refresh();
      paint();
      status(text("refreshed"));
    });
    click("new-window", async () => {
      await send({ kind: "newWindow" });
    });
    click("backup", async () => {
      const backup = await send({ kind: "backup" });
      if (backup)
        status(
          text("verifiedAt", {
            number: backup.revision,
            time: dateTime(backup.time),
            location: backup.location,
          }),
        );
    });
    click("preview", () => preview(home, editor));
    element("upgrade").hidden = !editor.drafts.data.canUpgrade;
    click("upgrade", async () => {
      const result = await send({ kind: "upgrade" });
      if (result) openRepository(result, home);
    });
    element("close").onclick = () => {
      if (hasDrafts(editor)) confirm("close", close);
      else void run(close);
    };
    (element(focus ?? first) ?? element(first))?.focus();
  }
  paint();
  if (data.safetyBackup) status(text("safety", { location: data.safetyBackup }));
}

const tableNames: Record<string, Label> = {
  topic: "topicTable",
  inbox: "table_inbox",
  agenda_template: "table_agenda_template",
  point_template: "table_point_template",
  point_origin: "table_point_origin",
  meeting_series: "table_meeting_series",
  task_edge: "table_task_edge",
  task_series: "table_task_series",
  occurrence_skip: "table_occurrence_skip",
  timeline_event: "table_timeline_event",
  timeline_delta: "table_timeline_delta",
  meeting_done: "table_meeting_done",
  recycle: "table_recycle",
  recycle_policy: "table_recycle_policy",
  resource_format: "table_resource_format",
  meeting_resource: "table_meeting_resource",
  note_resource: "table_note_resource",
  goal: "table_goal",
  goal_task: "table_goal_task",
  task_estimate: "table_task_estimate",
  daily_hours: "table_daily_hours",
  hours_reminder: "table_hours_reminder",
  focus_session: "table_focus_session",
  hours_notice: "table_hours_notice",

  trial_batch: "trialBatch",
  meeting: "meetings",
  point: "pointTable",
  reply: "replyTable",
  task: "actions",
  occurrence: "occurrenceTable",
  planned_day: "planned_day",
  meeting_task: "meeting_task",
  resource_blob: "resource_blob",
  resource: "resource",
  task_resource: "task_resource",
  change_record: "change_record",
  revision: "revisionTable",
  mutation_receipt: "mutation_receipt",
};

/**
 * Describe the validated file and differences without inheriting any active services.
 * @param review - Verified candidate in its own read-only session.
 * @param current - Bound workspace, absent at startup.
 */
function report(review: Preview, current?: Editor): void {
  element("tools").hidden = true;
  element("review").hidden = false;
  element("repository").textContent = review.snapshot.repositoryId;
  element("location").textContent = review.location;
  element("created").textContent = dateTime(review.time);
  element("draft-warning").hidden = !(current && hasDrafts(current));
  element("records").textContent = Object.entries(review.counts)
    .filter(([, value]) => value > 0)
    .map(([key, value]) => text(tableNames[key] ?? "records") + " " + value)
    .join(" · ");
  const { differences, targetRevision } = review;
  const canReplace = current && differences && targetRevision !== undefined;
  for (const node of document.querySelectorAll<HTMLElement>(".replacement")) node.hidden = !canReplace;
  if (canReplace) {
    const target = current.drafts.data;
    element("target").textContent =
      (review.target ?? target.fileName) + " · " + text("revision", { number: targetRevision });
    element("differences").hidden = false;
    for (const delta of differences) {
      const item = document.createElement("li");
      item.textContent = text("changeSummary", {
        ...delta,
        name: text(tableNames[delta.table] ?? "records"),
      });
      element("changes").append(item);
    }
  }
}

/**
 * Open an isolated read-only candidate. Keep the original form nodes intact for cancellation.
 * @param home - Picker callback used if a copy is opened.
 * @param current - Active session to compare against and restore on cancellation.
 */
export async function preview(home: () => void, current?: Editor): Promise<void> {
  const review = await send({ kind: "preview" });
  if (!review) return;
  const previous = document.querySelector("main")!;
  const editor = new Editor({ ...review.snapshot, writable: false }, paint);
  /**
   * Replace the active view only after the host verifies and publishes the requested file.
   * @param kind - Save under a new identity, or replace a reviewed target with backup protection.
   */
  async function restore(kind: "copy" | "replace"): Promise<void> {
    const result = await send({ kind });
    if (result) {
      openRepository(result, home);
      if (kind === "copy") status(text("restored"));
    }
  }
  /**
   * Show the review and let the user follow record links without leaving preview mode.
   * @param focus - Explicit keyboard target for a linked record.
   */
  function paint(focus?: string): void {
    const first = draw(editor);
    report(review!, current);
    click("cancel-preview", async () => {
      await send({ kind: "cancelPreview" });
      document.querySelector("main")!.replaceWith(previous);
      element(current ? "file-options" : "restore").focus();
      // The old timers retire while detached. Resume only this workspace's existing controls.
      for (const control of previous.querySelectorAll("#sync-state, #hosted-open"))
        control.dispatchEvent(new Event("sync-refresh"));
    });
    element("save-copy").onclick = () => {
      if (current && hasDrafts(current)) confirm("copy", () => restore("copy"));
      else void run(() => restore("copy"));
    };
    element("replace").onclick = () => confirm("replace", () => restore("replace"));
    (element(focus ?? first) ?? element(first))?.focus();
  }
  paint("preview-title");
}

/** Bind revision-aware review tools only to a supported workspace.
 * @param editor - Current workspace and record navigator.
 */
export function reviewTools(editor: Editor) {
  const active = editor.drafts.data;
  if (active.schemaVersion >= 5 && active.writable) {
    element("file-commands").append(
      button("Reports", () => void run(() => reports(editor)), "reports-open"),
      button("Activity", () => activity(editor), "activity-open"),
      button("Export readable files…", () => portable(active), "export-open"),
    );
  }
}
