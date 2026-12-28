/** @file Local report library, navigation and independent time totals. */
import type { Editor } from "./editor";
import { send } from "./bridge";
import { project, type Filter, type Summary } from "./report-data";
import { dialog, inspectTimeline } from "./features";
import { node, button } from "./week-controls";
import { today } from "./week-days";
import { run } from "./elements";

/** Optimistic preferences revision is separate from the shared repository revision. */
interface Library {
  version: number;
  items: Filter[];
}

/** Small native inputs retain familiar keyboard and screen-reader behavior.
 * @param host - Control row.
 * @param label - Visible name.
 * @param choices - Stable keys and display labels, omitted for dates.
 * @returns Bound control.
 */
export function control(host: HTMLElement, label: string, choices?: Record<string, string>) {
  const wrap = node("label", label);
  const input = choices ? node("select") : node("input");
  if (input instanceof HTMLSelectElement) {
    for (const [id, title] of Object.entries(choices!)) input.add(new Option(title, id));
  } else input.type = "date";
  input.setAttribute("aria-label", label);
  wrap.append(input);
  host.append(wrap);
  return input;
}

/** Compose a report editor from the current topic catalogue.
 * @param editor - Current file.
 * @param host - Control area.
 * @returns Fields with stable persistence names.
 */
function form(editor: Editor, host: HTMLElement) {
  const topics = Object.fromEntries(editor.drafts.data.topics.map((t) => [t.id, t.title]));
  const fields = {
    kind: control(host, "Show", {
      overdue: "Overdue tasks",
      completed: "Completed tasks",
      pending: "Unanswered points",
      follow: "Open follow-ups",
    }),
    topic: control(host, "Topic", { "": "All topics", ...topics }),
    start: control(host, "From"),
    end: control(host, "Through"),
    until: control(host, "Overdue before"),
    group: control(host, "Group by", { none: "No grouping", topic: "Topic", date: "Date" }),
    sort: control(host, "Sort by", { date: "Date", title: "Title" }),
    columns: control(host, "Columns", { all: "Full details", title: "Title only" }),
    density: control(host, "Cards", { comfortable: "Comfortable", compact: "Compact" }),
    theme: control(host, "Appearance", { light: "Light", dark: "Dark" }),
  };
  fields.until.value = today();
  return fields;
}

/** Open the exact source. Manual reporting is always repository-wide.
 * @param editor - Source window.
 * @param area - Replaceable results.
 * @param f - Current report.
 * @param summary - Revision-checked supplemental data.
 */
function render(editor: Editor, area: HTMLElement, f: Filter, summary: Summary) {
  const { filtered, group, topics, days, seconds, minutes } = project(editor.drafts.data, f, summary);
  area.dataset.theme = f.theme;
  area.dataset.density = f.density;
  const count = node("strong", filtered.length + (filtered.length === 1 ? " result" : " results"));
  count.setAttribute("role", "status");
  const time = node("details");
  time.append(
    node(
      "summary",
      "All topics · Reported " + (days.length ? minutes + " min" : "—") + " · Focus " + seconds + " s",
    ),
  );
  time.append(node("p", "Only reported days appear. Focus counts stopped sessions by UTC start date."));
  for (const [date, value] of days) time.append(node("p", date + " · " + value + " min"));
  area.replaceChildren(count, time);
  let previous = "";
  for (const entry of filtered) {
    const key = group(entry);
    if (previous !== key) area.append(node("h3", key));
    previous = key;
    const row = button(entry.title, () => editor.openRecord(entry.view, entry.id, entry.focus));
    row.className = "report-card";
    if (f.columns === "all")
      row.append(node("small", topics.get(entry.topic) + " · " + (entry.day || "Undated")));
    area.append(row);
  }
}

/** Atomically replace only the list this panel read.
 * @param change - Omit for read-only access.
 * @returns Host-confirmed local definitions.
 */
async function library(change?: Library): Promise<Library> {
  return (await send({ kind: "tabs", edit: { kind: "reports", change } })) as Library;
}

/** Keep definitions isolated to this repository, including saved dates and display choices.
 * @param editor - Bound live editor.
 */
export async function reports(editor: Editor) {
  const summary = (await inspectTimeline(editor, { kind: "report" })) as Summary;
  let saved = await library();
  const panel = dialog("Reports");
  panel.classList.add("reports");
  const bar = node("div", "", "report-bar"),
    body = node("div", "", "report-fields"),
    area = node("section", "", "report-results");
  const list = control(bar, "Saved reports", {}) as HTMLSelectElement;
  const name = node("input");
  name.setAttribute("aria-label", "Report name");
  name.placeholder = "Report name";
  name.maxLength = 60;
  const fields = form(editor, body);
  /** Gather visible filters only. @returns Persistable settings. */
  const read = () =>
    Object.fromEntries([
      ["name", name.value.trim()],
      ...Object.entries(fields).map(([k, v]) => [k, v.value]),
    ]) as unknown as Filter;
  const blank = read();
  /** Recalculate the displayed report without changing any saved definition. */
  const refresh = () => {
    const f = read();
    fields.until.parentElement!.hidden = f.kind !== "overdue";
    save.disabled = !!((f.start && f.end && f.end < f.start) || (f.kind === "overdue" && !f.until));
    if (save.disabled) {
      area.replaceChildren(node("p", "Check the report dates."));
      return;
    }
    render(editor, area, f, summary);
  };
  /** Restore the chosen report or reset to a blank definition. */
  const select = () => {
    const item = saved.items.find((i) => i.name === list.value) ?? blank;
    const topic = fields.topic as HTMLSelectElement;
    if (item.topic && ![...topic.options].some((o) => o.value === item.topic))
      topic.add(new Option("Unavailable topic", item.topic));
    for (const [key, input] of Object.entries(fields)) input.value = item[key as keyof Filter];
    name.value = item.name;
    remove.disabled = !item.name;
    refresh();
  };
  /** Rebuild the library after a host acknowledgement. @param selected - Name to restore. */
  const update = (selected: string) => {
    list.replaceChildren(
      new Option("New report", ""),
      ...saved.items.map((i) => new Option(i.name, i.name)),
    );
    list.value = selected;
    select();
  };
  /** Request a versioned save or removal. @param deleting - Remove the selected report. @returns Immediately while the operation latch tracks the write. */
  const persist = (deleting: boolean) =>
    void run(async () => {
      const f = read();
      if (!deleting && !f.name) throw new Error("invalid_request");
      const items = saved.items.filter((i) => i.name !== (deleting ? list.value : f.name));
      if (!deleting) items.push(f);
      saved = await library({ version: saved.version, items });
      update(deleting ? "" : f.name);
    });
  const remove = button("Delete report", () => persist(true));
  const save = button("Save report", () => persist(false));
  bar.append(name, save, remove);
  list.onchange = select;
  body.onchange = refresh;
  panel.append(bar, body, area);
  update("");
}
