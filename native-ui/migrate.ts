/** @file Window-local review of generated files and pilot cutover. */
import { transfer } from "./bridge";
import type { Editor } from "./editor";
import { element, run, status } from "./elements";
import { dialog } from "./features";
import { text, type Label } from "./labels";
import { changes, inventory, type Review } from "./migrate-review";
import { hasDrafts } from "./tabs";
import { button, node } from "./week-controls";
export { migrateLabels } from "./migrate-labels";

/** A single dialog replaces its contents after each confirmed host response. */
interface Panel {
  host: HTMLDialogElement;
  editor: Editor;
  body: HTMLElement;
  token?: string;
}

/** Preserve the current review on native cancellation.
 * @param panel - Current modal.
 * @param request - Closed migration operation.
 */
function request(panel: Panel, request: { kind: string; [key: string]: unknown }): void {
  void run(async () => {
    const data = await transfer<Review | null>("migrate", request);
    if (!data) return;
    panel.token = data.token;
    if (!panel.host.isConnected) {
      release(panel);
      return;
    }
    show(panel, data, request.kind === "report");
    panel.host.scrollTop = 0;
  });
}

/** Release source authority on dismissal, even when review was rejected by the host.
 * @param panel - Current modal.
 */
function release(panel: Panel): void {
  if (panel.token)
    void transfer("migrate", { kind: "cancel", token: panel.token }).catch(() => undefined);
  panel.token = undefined;
}

/** Add a separate, unchecked acknowledgement.
 * @param panel - Current modal.
 * @param id - Stable control name.
 * @param title - English resource key.
 * @returns Associated checkbox.
 */
function consent(panel: Panel, id: string, title: Label): HTMLInputElement {
  const label = node("label", text(title));
  const field = node("input");
  field.type = "checkbox";
  field.id = id;
  label.prepend(field);
  panel.body.append(label);
  return field;
}

/** Collect corrections by the host-issued topic ID, keeping paths out of commands.
 * @param panel - Current modal.
 * @param data - Reviewed proposal.
 * @returns Whether a name differs from the accepted mapping.
 */
function topics(panel: Panel, data: Review): () => boolean {
  const names = { ...data.names };
  const form = node("details");
  form.append(node("summary", text("migrateUpdate")), node("p", text("migrateSkip")));
  for (const [key, value] of Object.entries(names)) {
    const label = node("label", text("migrateTopic", { name: data.folders[key] }));
    const input = node("input");
    input.value = value;
    input.maxLength = 256;
    input.oninput = () => {
      names[key] = input.value;
    };
    label.append(input);
    form.append(label);
  }
  form.append(
    button(
      text("migrateUpdate"),
      () => request(panel, { kind: "review", token: data.token, names, store: data.store }),
      "migrate-update",
    ),
  );
  panel.body.append(form);
  return () => Object.keys(names).some((key) => names[key] !== data.names[key]);
}

/** Require a fresh mapping, valid conflict choices and explicit consent before publication.
 * @param panel - Current modal.
 * @param data - Proposal being considered.
 * @param decisions - Explicit per-row decisions.
 */
function approve(panel: Panel, data: Review, decisions: Record<string, string>): void {
  const dirty = topics(panel, data);
  const omissions = data.warnings.length ? consent(panel, "migrate-omissions", "migrateOmit") : null;
  const accepted = consent(panel, "migrate-consent", data.compare ? "migrateProtect" : "migrateWrite");
  const save = button(
    text(data.compare ? "migrateFinish" : "migrateApprove"),
    () => {
      request(panel, {
        kind: data.compare ? "reconcile" : "import",
        token: data.token,
        consent: accepted.checked,
        omissions: !!omissions?.checked,
        decisions,
      });
    },
    "migrate-approve",
  );
  const hint = node("p", text("migrateReviewSource"));
  panel.body.append(hint, save);
  /** Re-evaluate the exact state after edits, including clearing a selected side. */
  function check(): void {
    hint.hidden = !dirty();
    const unresolved = data.changes?.some((change, index) => change.required && !decisions[index]);
    save.disabled =
      !accepted.checked ||
      omissions?.checked === false ||
      !!unresolved ||
      dirty() ||
      data.warnings.some((w) => w.reason === "duplicateTopic");
  }
  panel.body.oninput = check;
  panel.body.onchange = check;
  check();
}

/** Render an unresolved store choice, reviewed source, comparison or durable result.
 * @param panel - Current modal.
 * @param data - Host response for this window.
 * @param saved - Whether these records belong to the currently open file.
 */
function show(panel: Panel, data: Review, saved: boolean): void {
  const area = panel.body;
  area.oninput = area.onchange = null;
  area.replaceChildren();
  if (!data.store) {
    area.append(node("p", text("migrateStore")));
    for (const store of ["markdown", "sqlite"]) {
      area.append(
        button(
          text(store === "markdown" ? "migrateMarkdown" : "migrateSqlite"),
          () => request(panel, { kind: "review", token: data.token, names: {}, store }),
          "migrate-" + store,
        ),
      );
    }
    return;
  }
  if (!data.token) {
    element("migrate-defer").textContent = text("close");
    area.append(
      node(
        "p",
        text(saved ? "migratePast" : "migrateVerified", { count: data.verifiedRows! }),
        "migrate-result",
      ),
    );
    if (data.originals) area.append(node("p", text("migrateSafe", { name: data.originals })));
  }
  area.append(node("h3", text(data.compare ? "migrateCutover" : "migratePreview")));
  if (saved) boards(panel, data);
  inventory(area, data);
  const decisions = changes(area, data);
  if (data.token) approve(panel, data, decisions);
}

/** Pause the review when a draft exists and keep the original file selected after creation.
 * @param editor - Current ordinary workspace.
 */
function start(editor: Editor): void {
  if (hasDrafts(editor)) {
    status(text("trialDraft"), true);
    return;
  }
  const host = dialog(text("migrateTitle"));
  host.classList.add("migrate");
  const body = node("div");
  const panel: Panel = { host, body, editor };
  host.addEventListener("close", () => release(panel), { once: true });
  const expectedRevision = editor.drafts.data.revision;
  body.append(
    node("p", text("migrateIntro")),
    button(
      text("migrateInspect"),
      () => request(panel, { kind: "inspect", expectedRevision, compare: false }),
      "migrate-inspect",
    ),
    button(
      text("migrateCompare"),
      () => request(panel, { kind: "inspect", expectedRevision, compare: true }),
      "migrate-compare",
    ),
    button(text("migrateReport"), () => request(panel, { kind: "report" }), "migrate-report"),
  );
  host.append(
    body,
    button(text("migrateDefer"), () => host.close(), "migrate-defer"),
  );
}

/** Install only in ordinary writable repositories. No source or network is consulted on mount.
 * @param editor - Workspace receiving file actions.
 */
export function mount(editor: Editor): void {
  const data = editor.drafts.data;
  if (data.schemaVersion === 5 && data.writable && !data.trial && !data.protected)
    element("file-commands").append(button(text("migrateOpen"), () => start(editor), "migrate-open"));
}

/** Open a mapped topic view only when the imported file is actually selected.
 * @param panel - Receipt dialog inside the active repository.
 * @param data - Original board mapping.
 */
function boards(panel: Panel, data: Review): void {
  const { editor } = panel;
  for (const board of data.boards) {
    const topic = editor.drafts.data.topics.find((row) => row.id === board.topicId && !row.archived);
    if (!topic) continue;
    panel.body.append(
      button(text("migrateBoardLink", { board: board.title, topic: topic.title }), () => {
        panel.host.close();
        editor.topic = topic.id;
        editor.show("board");
      }),
    );
  }
}
