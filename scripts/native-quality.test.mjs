/** @file Regression cases for architectural boundaries in the native and browser hosts. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFile } from "./native-quality/dependencies.mjs";

const rejected = [
  ["src/controllers/search.ts", "db.get(`SELECT id FROM events WHERE id = ${id}`)", "SQL"],
  ["src-tauri/src/controller.rs", 'include_str!("migration.sql")', "SQL"],
  ["native-core/src/domain/value.rs", "use crate::ui;", "ui"],
  ["src/entities/value.ts", 'import { display } from "../ui.ts"', "../ui.ts"],
  ["src/controllers/save.ts", 'db.run("INSERT INTO events VALUES (?)")', "SQL"],
  ["src/controllers/read.ts", "db.get(`SELECT * FROM events`)", "SQL"],
  ["src/controllers/open.ts", 'import { DatabaseSync } from "node:sqlite"', "node:sqlite"],
  ["src-tauri/src/commands.rs", 'let sql = r#"DELETE FROM meetings"#;', "SQL"],
  ["native-core/src/controller.rs", "use rusqlite::Connection;", "rusqlite"],
  ["native-core/src/domain/date.rs", "use tauri::AppHandle;", "tauri"],
  ["src/services/date.ts", 'export { mount } from "../ui/window"', "../ui/window"],
  ["src/entities/day.ts", 'import React from "react"', "react"],
  ["native-ui/open.ts", "const token = process.env.KEY", "process.env"],
  ["native-ui/picker.ts", 'const api = await import("keytar")', "keytar"],
  ["src/ui/login.ts", 'navigator["credentials"].get({})', "credentials"],
];

for (const [file, source, target] of rejected) {
  test(file + " rejects " + target, () => {
    assert.throws(
      () => checkFile(file, source),
      (error) => error.message.includes(file) && error.message.includes(target),
    );
  });
}

test("Allow storage SQL, controller comments and localized renderer text", () => {
  checkFile("native-core/src/storage/tasks.rs", 'db.prepare("SELECT * FROM tasks");');
  checkFile("src/controllers/save.ts", '// Repository runs "INSERT INTO events".');
  checkFile("native-ui/picker.ts", 'const title = "Manage credentials"');
});
