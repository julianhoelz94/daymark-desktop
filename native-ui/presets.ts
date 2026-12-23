/** @file Name and switch the current file's device-local layouts through the owning window. */
import { send } from "./bridge";
import { rememberFocus } from "./command-focus";
import type { Editor } from "./editor";
import { run, status } from "./elements";
import { dialog } from "./features";
import { text } from "./labels";
import type { SavedLayout } from "./layout-store";
import { icon } from "./symbol";
import { namedLayout, useLayout } from "./tabs";
import { button, node } from "./week-controls";

/** Keep round trips inside the window's existing serialized host transport.
 * @param edit - One action on the profile's named layouts.
 * @returns Approved list of names, or one validated layout.
 */
async function request(edit: Record<string, unknown>) {
  return (await send({ kind: "tabs", edit })) as { items?: string[]; layout?: SavedLayout };
}

/** Open a device-only list, with explicit replacement and deletion.
 * @param editor - The primary workspace for the selected file.
 */
export function presets(editor: Editor): void {
  const restore = rememberFocus();
  const layout = namedLayout(editor);
  if (!layout) return;
  const owner = editor.drafts.data;
  const host = dialog(text("commandLayouts"));
  host.id = "workspace-presets";
  const list = node("div");
  const form = node("form");
  const name = node("input");
  name.id = "preset-name";
  name.autocomplete = "off";
  name.placeholder = text("presetName");
  name.setAttribute("aria-label", name.placeholder);
  name.required = true;
  const save = node("button", text("presetSave"));
  form.append(name, save);
  host.append(node("p", text("presetInfo")), form, list);
  let names: string[] = [];
  /** Render only while the host reply still belongs to this file.
   * @param items - Approved, bounded set of layout names.
   */
  function display(items?: string[]): void {
    if (!host.isConnected || editor.drafts.data !== owner || !items) return;
    names = items;
    list.replaceChildren(...items.map(row));
    name.value = "";
    save.textContent = text("presetSave");
    name.focus();
  }
  /** Replace tabs only after the native host verifies the scope and layout.
   * @param title - Previously stored name.
   */
  function apply(title: string): void {
    void run(async () => {
      const result = await request({ kind: "loadPreset", name: title });
      if (!host.isConnected || editor.drafts.data !== owner || !result.layout) return;
      host.close();
      restore();
      if (!(await useLayout(editor, result.layout))) status(text("layoutError"), true);
    });
  }
  /** Give each row independent load and two-step deletion controls.
   * @param title - Untrusted label as plain text.
   * @returns One keyboard-accessible row.
   */
  function row(title: string): HTMLElement {
    const line = node("div", "", "preset-row");
    const open = button(title, () => apply(title));
    const remove = button(text("presetRemove", { name: title }), () => {
      const confirm = button(
        text("presetConfirm"),
        () =>
          void run(async () => {
            const result = await request({ kind: "deletePreset", name: title });
            display(result.items);
          }),
      );
      const cancel = button(text("cancel"), () => {
        line.replaceChildren(open, remove);
        remove.focus();
      });
      line.replaceChildren(node("span", title), confirm, cancel);
      cancel.focus();
    });
    icon(remove, "M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7");
    line.append(open, remove);
    return line;
  }
  name.oninput = () => {
    save.textContent = text(names.includes(name.value.trim()) ? "presetUpdate" : "presetSave");
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title || !host.isConnected || editor.drafts.data !== owner) return;
    void run(async () => {
      const result = await request({ kind: "savePreset", name: title, layout });
      display(result.items);
    });
  };
  name.focus();
  void run(async () => display((await request({ kind: "presets" })).items));
}
