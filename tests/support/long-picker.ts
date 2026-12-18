/** @file Separate browser test entry point exercising long labels and a missing restore translation. */
import { mountPicker } from "../../native-ui/picker";

mountPicker("en-XA", {
  mode: "Local files only",
  heading: "Choose a repository on this computer",
  status: "Keep your meeting notes and tasks together in one local file.",
  "create-label": "Create a new repository on this computer",
  "create-detail": "Start with a completely empty .daymark file stored on this computer.",
  "open-label": "Open an existing repository from a local file",
  "open-detail": "Choose a .daymark file that you already have on this computer.",
  "restore-detail": "Recover your work from a backup copy you previously saved.",
});
