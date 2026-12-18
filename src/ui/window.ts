/** @file Offline capture and date editing for the first end-to-end scenario. */
import type { Action, Bridge, Request } from "../entities/action";

/**
 * Render one linked meeting safely even when the reply contains markup.
 * @param row - Stored meeting and action.
 * @param send - Save a date change through the validated command bridge.
 * @returns One calendar entry with an expandable reply.
 */
function card(row: Action, send: (request: Request) => Promise<void>): HTMLElement {
  const item = document.createElement("article");
  item.innerHTML =
    '<h3></h3><details><summary></summary><p></p></details><label>Move to <input type="date" required></label><span></span>';
  item.querySelector("h3")!.textContent = row.task;
  item.querySelector("summary")!.textContent = row.meeting;
  item.querySelector("p")!.textContent = row.reply;
  item.querySelector("span")!.textContent = "Due " + row.due.split("-").reverse().join(".");
  const date = item.querySelector("input")!;
  date.value = row.planned;
  date.onchange = () => send({ kind: "move", id: row.id, planned: date.value });
  return item;
}

/**
 * Bind a window to one repository and keep unsaved text on write failure.
 * @param invoke - Bridge supplied by the test host.
 * @returns A promise that resolves when the initial rows have loaded.
 */
export async function mount(invoke: Bridge): Promise<void> {
  const form = document.querySelector("form")!;
  const list = document.querySelector("section")!;
  const message = document.querySelector("output")!;
  let rows: Action[] = [];
  /** Serialize actions while the UI waits for durable state.
   * @param request - Capture, reschedule or read request.
   * @returns A promise that resolves after rendering the outcome.
   */
  async function send(request: Request): Promise<void> {
    form.querySelector("button")!.disabled = true;
    list.inert = true;
    try {
      rows = await invoke(request);
      if (request.kind === "capture") form.reset();
      message.textContent = rows.length + " saved";
    } catch {
      message.textContent = "Could not save or load. Check the data and try again.";
    } finally {
      list.replaceChildren(...rows.map((row) => card(row, send)));
      form.querySelector("button")!.disabled = false;
      list.inert = false;
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(form);
    return send({
      kind: "capture",
      draft: {
        meeting: String(data.get("meeting")),
        task: String(data.get("task")),
        reply: String(data.get("reply")),
        planned: String(data.get("planned")),
        due: String(data.get("due")),
      },
    });
  };
  await send({ kind: "list" });
}
