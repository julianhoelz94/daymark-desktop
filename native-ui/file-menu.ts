/** @file Organize the available commands after the current file supplies its capabilities. */
import { element } from "./elements";
import { text, type Label } from "./labels";
import { glyph } from "./symbol";

const lock = "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3M12 14v3";
const health = "M3 5l9-3 9 3v6c0 6-5 9-9 11-4-2-9-5-9-11zM8 12l3 3 5-6";
const commands: Array<[Label, Record<string, string>]> = [
  [
    "fileEssentials",
    {
      "reports-open": "M4 19V9m8 10V4m8 15v-7",
      "activity-open": "M3 12h4l3-7 4 14 3-7h4",
      "export-open": "M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6",
      "migrate-open": "M12 3v12m-5-5 5 5 5-5M4 14v6h16v-6",
      "protection-manage": lock,
      "health-open": health,
    },
  ],
  [
    "fileAccounts",
    {
      "sync-open": "M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6M21 14a9 9 0 0 1-16 4l-2-3m0 6v-6h6",
      "hosted-open": "M5 20a7 6 0 0 1 14 0M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
    },
  ],
  [
    "fileCopies",
    {
      backup: "",
      preview: "",
      "schedules-open": "",
      "remote-open": "M7 18H6a5 5 0 0 1-1-10 7 7 0 0 1 14 1 4.5 4.5 0 0 1 0 9h-2M12 12v9m-3-3 3 3 3-3",
    },
  ],
];

/** Group only commands available in this repository. Preserve focus and existing native bindings. */
export function organizeFiles(): void {
  const area = element("file-commands");
  for (const [label, items] of commands) {
    const group = document.createElement("div");
    for (const [id, path] of Object.entries(items)) {
      const button = element(id);
      if (!button || button.hidden) continue;
      if (path) button.prepend(glyph(path));
      group.append(button);
    }
    if (!group.childElementCount) continue;
    const heading = document.createElement("span");
    heading.textContent = text(label);
    heading.id = label;
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", label);
    group.prepend(heading);
    area.insertBefore(group, area.querySelector(".file-details"));
  }
}

/** Keep protection and diagnostics discoverable below the ordinary local choices. */
export function pickerTools(): void {
  element("protected-create").prepend(glyph(lock));
  element("protected-open").prepend(glyph("M2 14h12v8H2zM5 14v-4a4 4 0 0 1 8 0M15 7h7M19 4l3 3-3 3"));
  element("health-inspect").prepend(glyph(health));
}
