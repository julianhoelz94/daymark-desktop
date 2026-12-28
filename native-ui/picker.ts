/** @file Start a local session only after the user chooses a file or the host binds a window. */
import { pickerReady } from "./measure";
import { bindGlobalCapture } from "./inbox-shortcut";
import { pickerTools } from "./file-menu";
import { healthPicker } from "./health";
import { protectionPicker } from "./protection";
import { send } from "./bridge";
import { click, element, run } from "./elements";
import { english, label, language, text } from "./labels";
import { openRepository, preview } from "./repository";

/**
 * Populate the first screen and focus its first action. UI language never sets the calendar format.
 * @param locale - Language tag of the supplied local resource.
 * @param translations - Optional overrides. Every missing string falls back to English.
 */
export function mountPicker(locale = "en", translations: Partial<typeof english> = {}): void {
  language(locale, translations);
  bindGlobalCapture();
  const picker = element("picker");
  /** Reuse the initial screen after closing a repository. */
  const ready = () => {
    document.querySelector("main")!.replaceWith(picker);
    label(element("status"), "status");
    element("status").classList.remove("error");
    element("create").focus();
  };
  document.title = text("brand");
  for (const key of ["brand", "mode", "heading", "status"] as const) label(element(key), key);
  for (const action of ["create", "open", "restore"] as const) {
    for (const part of ["label", "detail"] as const) {
      const key = `${action}-${part}` as const;
      label(element(key), key);
    }
    click(action, async () => {
      if (action === "restore") return preview(ready);
      const data = await send({ kind: action });
      if (data) openRepository(data, ready);
    });
  }
  protectionPicker((data) => openRepository(data, ready));
  healthPicker();
  pickerTools();
  element("create").focus();
  void run(async () => {
    const current = await send({ kind: "current" });
    if (current) openRepository(current, ready);
    pickerReady();
  });
}
