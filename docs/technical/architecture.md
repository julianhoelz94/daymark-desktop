# How one action is saved

Start with the [version 1 command contract](commands.md) for new client and adapter work. It defines meeting capture, reading, date moves, retries and conflict handling. The workflow below describes the earlier browser preview.

The current prototype proves offline behavior at the command boundary. The browser has no database credentials or path input. A test host supplies the transport. The [desktop plan](../plans/daymark-desktop.md) describes the intended Tauri and Rust implementation.

1. [The window](../../src/ui/window.ts) reads the form, sends a command and renders the committed result as text. It retains unsaved input when a write fails.
2. [Entities](../../src/entities/action.ts) define the capture fields and the three commands. The [controller](../../src/controllers/actions.ts) dispatches each command to the repository bound by the host.
3. [Planning rules](../../src/services/planning.ts) trim outer whitespace, reject empty fields and validate ISO calendar days. Neither date implies the other.
4. [The temporary SQLite adapter](../../src/prototype/sqlite.ts) inserts a meeting and task in one transaction. Their IDs are independent of titles. A failed second insert rolls back both records. A move updates only the selected planned day.
5. [The E2E test](../../tests/e2e/offline.spec.ts) writes a consistent SQLite snapshot to a fresh path, copies it, reopens it and verifies the linked content in another offline browser context.

## Native entry point

The [native picker](native-picker.md) uses a separate asset directory and no command handlers. It has no access to the experimental database. The Tauri window is the first slice of the desktop plan. The browser flow above remains the executable reference for the meeting workflow.

## Where tests belong

Test a calendar rule in [planning tests](../../tests/planning.test.ts). Exercise persistence in [SQLite tests](../../tests/sqlite.test.ts) and UI recovery in [window tests](../../tests/window.test.ts). Add a Playwright case when a change crosses the command boundary. A fixture seed reproduces the generated text and dates. Database identities remain freshly generated.

## Limits of this experiment

The file schema is disposable. There are no production migrations, encryption, user restore controls, sync or native notifications yet. The preview holds all data in memory. The test runner writes disposable databases under ignored directories. The Node adapter is a reference for the Rust implementation and must never open user data.

The [portable repository decision](portable-repository.md) defines version negotiation, schema ownership, recovery and migration for the native prototype. Every migration needs a pre-upgrade backup, failure test and documented recovery procedure. The [file transfer guide](../user/move-a-repository.md) describes the intended user workflow.
