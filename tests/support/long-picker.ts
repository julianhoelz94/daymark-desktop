/** @file Separate browser test entry point exercising long labels and a missing restore translation. */
import { language, label, type Label } from "../../native-ui/labels";
import { mountPicker } from "../../native-ui/picker";

const translations = {
  mode: "Local files only",
  heading: "Choose a repository on this computer",
  status: "Keep your meeting notes and tasks together in one local file.",
  "create-label": "Create a new repository on this computer",
  "create-detail": "Start with a completely empty .daymark file stored on this computer.",
  "open-label": "Open an existing repository from a local file",
  "open-detail": "Choose a .daymark file that you already have on this computer.",
  "restore-detail": "Recover your work from a backup copy you previously saved.",
};

// The native harness evaluates this bundle after the production picker has mounted.
// Relabel the existing controls without binding another host session or command handler.
if ("daymarkRequests" in window) {
  language("en-XA", translations);
  const keys: Label[] = [...(Object.keys(translations) as Label[]), "restore-label"];
  for (const key of keys) label(document.getElementById(key)!, key);
} else {
  mountPicker("en-XA", translations);
}
