/** @file Render the local repository picker without reading files or connecting to host services. */

const english = {
  brand: "Daymark",
  mode: "Local only",
  heading: "Choose a repository",
  status: "File actions are unavailable in this preview.",
  "create-label": "Create repository",
  "create-detail": "Start with an empty .daymark file.",
  "create-error": "Creating repositories is unavailable in this preview.",
  "open-label": "Open repository",
  "open-detail": "Use a .daymark file on this computer.",
  "open-error": "Opening repositories is unavailable in this preview.",
  "restore-label": "Restore backup",
  "restore-detail": "Recover your work from a saved copy.",
  "restore-error": "Restoring backups is unavailable in this preview.",
};

/** Every accessible name, description and status uses the same local resource keys. */
type Label = keyof typeof english;

/**
 * Populate the first screen and focus its first action. UI language never sets the calendar format.
 * @param locale - Language tag of the supplied local resource.
 * @param translations - Optional overrides. Every missing string falls back to English.
 */
export function mountPicker(locale = "en", translations: Partial<Record<Label, string>> = {}): void {
  document.documentElement.lang = Object.keys(translations).length ? locale : "en";

  /**
   * Mark each fallback's language for screen readers, including subsequent live announcements.
   * @param id - Text container in the picker.
   * @param key - Translation to display, normally the container's own name.
   */
  function show(id: Label, key: Label = id): void {
    const node = document.getElementById(id)!;
    node.lang = translations[key] ? locale : "en";
    node.textContent = translations[key] || english[key];
  }

  show("brand");
  document.title = document.getElementById("brand")!.textContent!;
  show("mode");
  show("heading");
  show("status");
  for (const action of ["create", "open", "restore"] as const) {
    show(`${action}-label`);
    show(`${action}-detail`);
    // Keep unavailable actions discoverable. Explain the limitation without invoking a file operation.
    document.getElementById(action)!.onclick = () => show("status", `${action}-error`);
  }
  document.getElementById("create")!.focus();
}
