/** @file Explicit in-place opt-in, selective batch rollback and original backup comparison. */
import { transfer } from "./bridge";
import { command } from "./features";
import type { Editor } from "./editor";
import { text, calendarDay } from "./labels";
import { status, run } from "./elements";
import { add, approval, clean, compare, done, panel, type Comparison } from "./health-controls";

/** Every reviewed action is bound to the exact repository and outstanding delivery state. */
interface Batch {
  token: string;
  name: string;
  repository: string;
  revision: number;
  pending: number;
  sync: boolean;
  remote: boolean;
  plan:
    | {
        seed: string;
        anchor: string;
        counts: Record<string, number>;
      }
    | {
        removed: number;
        kept: number;
        details: { kind: string; id: string; title: string; count: number; remove: boolean }[];
      };
}

/** A local pre-batch image can outlive a successful selective removal. */
interface Entry {
  batch: string;
  revision: number;
  removed: boolean;
  local: boolean;
}

/** Commit one reviewed operation and re-read the real workspace.
 * @param editor - Active workspace.
 * @param host - Existing review.
 * @param token - Unconsumed one-use decision.
 */
async function apply(editor: Editor, host: HTMLDialogElement, token: string): Promise<void> {
  const saved = await transfer<{ revision: number }>("health", {
    kind: "apply",
    token,
    acknowledged: true,
  });
  done(host);
  await editor.drafts.refresh();
  editor.paint();
  status(text("healthCommitted", { revision: saved.revision }));
}

/** Make the selection, transfer exposure and the rollback scope visible before consent.
 * @param editor - Current file binding.
 * @param batch - Exact host proposal.
 */
function review(editor: Editor, batch: Batch): void {
  const { name, repository, revision, pending, plan } = batch;
  const host = panel("seed" in plan ? "healthAddTitle" : "healthRemoveTitle");
  add(host, "p", text("healthRepository", { name, repository, revision }));
  add(
    host,
    "p",
    text("healthDelivery", {
      pending,
      sync: text(batch.sync ? "healthOn" : "healthOff"),
      backup: text(batch.remote ? "healthOn" : "healthOff"),
    }),
  );
  add(host, "p", text("healthSafety"));
  if ("seed" in plan) {
    add(host, "p", text("healthGenerator", { seed: plan.seed, anchor: calendarDay(plan.anchor) }));
    add(
      host,
      "p",
      Object.entries(plan.counts)
        .map(([key, n]) => key.replaceAll("_", " ") + " " + n)
        .join(" · "),
    );
    add(host, "p", text("healthRisk"));
    approval(host, "healthAddConsent", "healthInsert", () => apply(editor, host, batch.token));
  } else {
    add(host, "p", text("healthRoll", { removed: plan.removed, kept: plan.kept }));
    for (const item of plan.details) {
      add(
        host,
        "p",
        text("healthRecord", {
          label: text(item.remove ? "healthDelete" : "healthRetain"),
          title: item.title,
          id: item.id,
          count: item.count,
        }),
      );
    }
    if (plan.removed)
      approval(host, "healthDeleteConsent", "healthPrune", () => apply(editor, host, batch.token));
  }
}

/** Offer the guarded variant after the default isolated copy in the revealed Developer panel.
 * @param parent - Revealed trial controls.
 * @param editor - Active workspace.
 * @param today - Local day at proposal time.
 */
export function inPlace(parent: HTMLElement, editor: Editor, today: () => string): void {
  if (editor.drafts.data.schemaVersion !== 5) return;
  const button = command(text("healthCurrent"), () =>
    clean(editor, async () => {
      const proposal = await transfer<Batch>("health", {
        kind: "generate",
        anchor: today(),
        revision: editor.drafts.data.revision,
      });
      review(editor, proposal);
    }),
  );
  button.id = "health-current";
  parent.append(button);
}

/** Show both available recovery options after restart, never an automatic replacement.
 * @param host - Existing list.
 * @param editor - Current workspace.
 * @param item - Persisted change identity.
 */
function entry(host: HTMLDialogElement, editor: Editor, item: Entry): void {
  const card = add(host, "section", "");
  const { batch } = item;
  const revision = editor.drafts.data.revision;
  add(card, "h3", text("healthBatchInfo", { batch, revision: item.revision }));
  if (!item.local) {
    add(card, "p", text("healthNoPin"));
    return;
  }
  if (item.removed) add(card, "p", text("healthDone"));
  else
    card.append(
      command(
        text("healthSelective"),
        () =>
          void run(async () => {
            const proposal = await transfer<Batch>("health", { kind: "remove", revision, batch });
            done(host);
            review(editor, proposal);
          }),
      ),
    );
  card.append(
    command(
      text("healthFull"),
      () =>
        void run(async () => {
          compare(host, await transfer<Comparison>("health", { kind: "rollback", revision, batch }));
        }),
    ),
  );
}

/** Backups provides direct access to pinned recovery even with Developer hidden.
 * @param parent - Existing backup action row.
 * @param editor - Current workspace.
 */
export function batchRecovery(parent: HTMLElement, editor: Editor): void {
  if (editor.drafts.data.schemaVersion !== 5) return;
  const button = command(text("healthBatches"), () =>
    clean(editor, async () => {
      const rows = await transfer<Entry[]>("health", {
        kind: "batches",
        revision: editor.drafts.data.revision,
      });
      const host = panel("healthBatches");
      if (!rows.length) add(host, "p", text("healthNoBatches"));
      for (const item of rows) entry(host, editor, item);
    }),
  );
  button.id = "health-batches";
  parent.append(button);
}
