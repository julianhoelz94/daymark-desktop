/** @file Explicit read-only diagnostics in the session-only Developer section. */
import { transfer } from "./bridge";
import { node, button } from "./week-controls";
import { dialog } from "./features";
import type { Editor } from "./editor";
import { metrics } from "./measure";
import { run, status } from "./elements";

/** The schema inventory is local. Only the aggregate summary has an export ticket. */
interface Preview {
  token: string;
  diagnostic: Record<string, number | null>;
  tables: string[];
}

/** Run a private, disposable queue with two competing edits. No transport is installed.
 * @param host - Lifetime of the simulated offline peer.
 */
function simulate(host: HTMLElement) {
  const simulation = node("section");
  const output = node("p", "Simulation · Offline · 0 queued");
  const queue = new Set<string>();
  const edit = button("Queue test deadline", () => {
    queue.add("2031-02-01");
    output.textContent = "Simulation · Offline · " + queue.size + " queued";
  });
  const connect = button("Reconnect test peer", () => {
    const peer = "2031-02-02";
    output.textContent = queue.size
      ? "Simulation · Conflict · " + [...queue, peer].join(" / ")
      : "Simulation · No local change";
    queue.clear();
  });
  simulation.append(
    output,
    edit,
    connect,
    button("Stop simulation", () => simulation.remove()),
  );
  host.append(simulation);
}

/** No SQL, rows or arbitrary strings are submitted with the numeric report.
 * @param editor - Active committed workspace.
 */
export async function inspect(editor: Editor) {
  const data = editor.drafts.data;
  const report = await transfer<Preview>("health", {
    kind: "performance",
    revision: data.revision,
    metrics: metrics(),
  });
  const panel = dialog("Local diagnostics");
  panel.classList.add("reports");
  const detail = node("details");
  detail.append(node("summary", "Read-only inspector"), node("p", report.tables.join(" · ")));
  for (const task of data.tasks.slice(0, 20)) detail.append(node("p", task.title + " · " + task.status));
  panel.append(
    detail,
    node(
      "p",
      "Export preview · Last 256 samples per clock. Null means unavailable. The inspector and simulation stay private.",
    ),
    node("pre", JSON.stringify(report.diagnostic, null, 2)),
  );
  panel.append(
    button(
      "Export diagnostic summary…",
      () =>
        void run(async () => {
          const saved = await transfer<boolean | null>("health", {
            kind: "export",
            token: report.token,
          });
          panel.close();
          if (saved) status("Diagnostic summary exported.");
        }),
    ),
    button("Simulate offline conflict", () => simulate(panel)),
  );
  panel.onclose = () => void transfer("health", { kind: "cancel" }).catch(() => undefined);
}
