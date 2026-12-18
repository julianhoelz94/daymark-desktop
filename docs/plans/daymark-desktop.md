# Daymark Desktop implementation plan

**Planning draft · 18 December 2026 · Windows and macOS**

Build a desktop app that works entirely offline without an account. Keep a complete, portable `.daymark` file on each computer. Back up locally by default. Offer WebDAV and Google Drive as independent backup destinations. For simultaneous editing on two computers, optionally enable hosted sync on Coolify or standalone WebDAV sync. Keep the existing Obsidian plugin usable throughout development.

**Recommendation for the prototype.** Start with [Tauri 2, React, TypeScript and Rust](#desktop-framework-decision). Prove the offline meeting-to-calendar workflow first. Use the same workflow to test two simultaneous editors before committing to the desktop framework. The [testing pipeline](daymark-testing.md) defines the evidence needed for the pilot and release.

### Delivery priorities

The [build order](#8-build-order) assigns each capability to a milestone. Priorities describe which work other features depend on. All four priorities are in scope.

| Priority | Deliverables |
| --- | --- |
| P0 · Foundation | [Account-free local use](#account-free-local-use), [feature modules](#feature-modules), stable IDs and [links](#links-and-backlinks), migrations, [data protection and recovery](#data-protection-and-recovery), change tracking, sync and [performance targets](#performance-targets) |
| P1 · Essential workflows | Topics, meetings, tasks, calendar, resources, multiple windows, [backup destinations](#backup-destinations), [sync center](#sync-center), reviewed import and [portable exports](#portable-exports) |
| P2 · Productivity | [Command palette](#command-palette), [inbox and quick capture](#inbox-and-quick-capture), inline references, [workspaces](#workspaces) and keyboard navigation |
| P3 · Review and refinement | [Activity history](#activity-history), advanced reports, customization and [developer tools](#developer-tools) |

## 1. What opens on the desktop

On first launch, offer **Create repository**, **Open repository**, **Restore backup** and **Import from Obsidian**. A new repository opens empty with a **Create your first topic** action. Search, links, undo, hours and synchronization stay inside their repository.

### Account-free local use

Start in **Local only** mode. Go directly to the repository picker without a login screen, account creation, activation check or periodic online verification. All local workflows, including import, editing, search, attachments, reminders, export, backup and restore, must work on a computer that has never been online.

Keep three choices independent for each repository.

| Choice | Default | When credentials are needed |
| --- | --- | --- |
| Repository access | Open locally | Only a user-enabled local lock or encryption requires an unlock. It works offline. |
| Backup | Local folder | Connect WebDAV or Google Drive directly only when selected. Neither requires a Daymark account or Coolify server. |
| Two-way sync | Off | Hosted sync requires sign-in to the configured identity provider and device authorization. Standalone WebDAV uses the server’s own credentials. |

Offer **Connect a service** in settings. Never prompt for cloud access during local setup or start uploading a repository because a different one is connected. If a session expires, pause only the affected online operations and show **Reconnect**. Local edits and backups continue. Disconnecting stops transfers, clears the device’s connection credentials when no longer used and leaves local work and existing remote backups intact.

The fictional example below shows how someone might organize **Maple.daymark** after adding their own topics. They could also open **Pebble.daymark** alongside it. Use invented names throughout documentation, mockups and development tests.

~~~text
Maple.daymark                                     Synced
├─ All topics          Board · Today · Calendar · Review · Goals
├─ Harbor Radio
├─ Juniper Press
├─ Kite Lab
├─ Lantern Festival
│  ├─ Overview         Open tasks · Next meetings · Pending points
│  ├─ Meetings         Dated notes and decisions
│  ├─ Notes            Freeform notes outside meetings
│  ├─ Tasks            Board and list
│  ├─ Calendar         Week and Month
│  └─ Resources        Links · Snippets · Images · Files
├─ Moonlit Arcade
├─ Orchard Maps
├─ Velvet Fox
└─ Shared tools        Inbox · Agenda templates · Hours · Search · Activity
~~~

**Topic** means a module such as Lantern Festival. A discussion inside a meeting is an **agenda point**. Each task, meeting and note has one owning topic. An agenda point can reference a task in another topic without copying or moving it. New actions inherit the meeting’s topic, with a visible override. In All topics, show the selected destination before saving.

- Create, rename, reorder, color and archive topics. Keep their IDs stable. Archiving preserves history, attachments and links. Support a parent topic in the schema so sections can be nested later.
- Keep topic colors as thin bars and names right-aligned on cards. All topics shows each task once, with multi-topic filters and saved views. The daily hours log belongs to the repository.
- Keep **New meeting**, **Templates**, **Hours**, search and the [sync center](#sync-center) available across views.

### Workspaces

Open a meeting and the combined calendar side by side in horizontal or vertical splits. Drag a tab into a second window or choose **Open in new window**. Pin frequent tabs, collapse the sidebar, navigate back and forward, and reopen recently closed tabs. Preserve the cursor, scroll position, date, filters and pending draft when moving or reopening a tab.

Save named workspaces per repository and computer. Restore windows, split positions, tabs and pins after restart. If a monitor is disconnected, bring the missing window onto an available display. Test switching between two saved layouts during a meeting and recovering an unsent reply after a restart.

### Command palette

Press **Ctrl+K** on Windows or **⌘K** on macOS anywhere in the app. Show recent items and contextual actions before typing. Search the entire active repository across topics, tasks, meetings, agenda points, answers, notes, templates and resources. Show the item type and topic alongside the title. Support opening a result in the current tab, a new tab or a split.

Enable keyboard-only navigation, task and meeting creation, topic switching, command execution and changes to task status, planned dates and deadlines. Use the same validation, dependency prompts and undo rules as the visible controls. Escape returns focus to the previous field with its draft intact. Verify the whole flow with the sidebar closed and two repositories open. Results must stay within the active repository.

### Inbox and quick capture

Offer a configurable global shortcut while Daymark is running, plus an in-app **Quick capture** action. The small capture window accepts tasks, ideas, links, screenshots, notes and follow-ups. Show the destination repository before saving. If several are open, let the user switch. If none is selected or the target is locked, ask the user to select or unlock one.

Save to a repository-level **Inbox** immediately, including offline. A capture can wait there without a topic. Later, choose a topic and convert or file the capture as a task, note or resource. Keep its references and attachments, including the original task for a follow-up. Complete filing and inbox removal in one transaction. Test capturing offline, restarting and filing on the other computer after sync. Only one item should remain.

### Links and backlinks

Type **@** in a content editor to search for a reference by name, type or topic. Support literal @ characters and email addresses. Let users copy a link to a precise item or agenda point. Each link stores the repository ID, stable target ID and relation type. Keep links valid through renames and topic moves.

- Reference meetings, notes and resources from tasks. Link a note to an individual agenda point. Turn a meeting answer into a linked follow-up task with a return link to the answer.
- Reuse a resource across tasks, meetings and notes. Show **Referenced by** on each item and jump to the exact source. Preserve the separate Agenda and Action item relationships.
- Verify that renaming a meeting and moving a linked task to another topic preserves navigation in both directions. Removing one reference must leave the target and its other references intact. Show a recovery action for targets in the recycle bin.

### Paste into Resources

Open a topic’s **Resources** and press **Ctrl+V** on Windows or **⌘V** on Mac. A visible **Paste** button does the same thing. Save immediately to the current topic, suggest an editable title from the clipboard and offer **Undo**. From All topics, ask for a destination if none is selected.

| What you paste | What Daymark saves |
| --- | --- |
| A web address or copied hyperlink | A bookmark with the exact URL and copied label or hostname. Show the destination before opening it. Keep links to shared documents, meeting calls and chat messages intact. |
| A Daymark link from this repository | A shortcut to the original task, meeting, agenda point or note using its stable ID. |
| Text, an email excerpt, a chat message or code | A searchable snippet. Preserve line breaks, indentation and embedded links. Use the first nonempty line as the initial title. |
| Cells copied from a spreadsheet | A table preview with rows and columns. Keep the tab-separated text for copying back into a spreadsheet. |
| A screenshot, image or files copied from Explorer or Finder | Embedded copies with thumbnails where supported. A multi-file paste creates one resource per file. |

Use the paperclip in a task, meeting or note to **Paste resource** or **Link existing resource**. Show where each resource is used. Removing a reference leaves the resource and its other links intact. Ordinary paste in an editor keeps inserting content at the cursor. Read the clipboard only when the user requests a paste.

Show a compact, searchable list with a type icon, title, preview and **Copy** action. Search titles, URLs, filenames and snippet text. Filter by type. Copy a bookmark’s original URL, a snippet’s full text, table cells, an image or a file without opening the editor.

Save bookmark details offline without fetching the destination. Opening an external link may require connectivity and access to the original service. Embedded files, images, tables and text travel inside the repository. When the clipboard provides several formats for the same item, create one resource and preserve the useful content. If no supported format is present, explain what can be pasted and leave the repository unchanged.

## 2. First working demonstration

In a disposable test environment, open Maple.daymark in two windows on Windows and open its synchronized copy on a Mac. Start a Lantern Festival meeting and type a question and reply. Create an action called “Confirm the parade route”, set a deadline and plan it for Friday. It should appear immediately in the festival and combined calendars. Move it to Monday on the Mac while continuing to type on Windows. The reply, new plan and original deadline must survive on both machines. Follow the dated link back to the exact meeting point.

Repeat offline. Give the same task different deadlines, then reconnect. Both values must remain visible for a decision. Restart both apps, recover unsent work and verify the chosen value. A retry or double completion of a recurring task must create only one successor.

## 3. Architecture and reuse

| Part | Proposed implementation |
| --- | --- |
| Desktop | Tauri 2 with React and TypeScript. Validate typing, clipboard, keyboard navigation and drag-and-drop on Windows and macOS during the first milestone. |
| Repository | Native SQLite behind a Rust worker. One owner and serialized write queue per open repository per computer. All windows use typed commands and subscribe to committed changes. |
| Meetings | Tiptap editor with a short Yjs trial for concurrent free-text editing. Keep agenda points, answers, links and decisions as individually addressable records. |
| Hosted sync | A small TypeScript API on Coolify with private PostgreSQL. Use HTTPS for durable pushes and pulls. A live connection signals new changes, with polling and reconnect catch-up as fallbacks. |
| Backup | One snapshot service with local folder, WebDAV and Google Drive adapters. Allow multiple destinations independently of sync. |
| WebDAV sync | One verified SQLite snapshot per repository for standalone sync. Keep the live sync URL separate from the backup location. Use standard WebDAV requests. |

Use [Tauri’s core process](https://v2.tauri.app/concept/process-model/) for privileged operations. Limit each window’s [capabilities](https://v2.tauri.app/security/capabilities/) to the commands it needs. Validate the calling window, repository, payload and expected revisions on every write. Keep SQL, file paths used for writes, credentials and provider requests out of the editor. Route a second launch of the same file to its existing owner or refuse a second writer.

**Migration boundary.** Express the legacy date, recurrence, planning and working-hours behavior in tests first. Keep legacy Markdown parsers in the importer. Desktop edits operate directly on repository records.

**Code boundaries.** Create a sibling desktop workspace. Keep entities, domain rules, application services, controllers, SQLite repositories, sync adapters, desktop UI and import tools separate. The plugin stays buildable independently. Keep JSDoc, add Rust documentation and retain dependency tests and the cognitive complexity ceilings of 15 per function and 80 per file.

### Feature modules

| Component | Responsibility and interface |
| --- | --- |
| Desktop application | Own windows and keyboard shortcuts. Send typed commands to controllers and render committed results. |
| Shared core | Entities define identity and state. Services implement rules. Controllers validate requests and coordinate decisions. Repository interfaces isolate storage. |
| Planning, meetings, resources, time tracking and templates | Each module owns its commands, queries, UI and behavior tests. Expose a public interface to other modules. |
| Synchronization and server | Translate committed changes into versioned messages. Keep Coolify and WebDAV adapters behind the same sync interface. The server handles pairing, authorization, ordering and delivery. |
| Backup service | Create and verify a local snapshot once. Each destination adapter can store, list, retrieve, verify and retire its own versions. Keep scheduling, retention and restore logic independent of provider sign-in. |
| Developer tools | Use the same service interfaces for fixture generation. Expose a separate read-only diagnostics interface. |

For example, the meeting controller requests a follow-up through the planning service. One transaction creates the task, links the answer, records the activity and queues sync when enabled. A failure leaves none of these changes behind. Test this with an in-memory repository and SQLite. Reject direct SQL in controllers, desktop framework imports in the shared core and access to another module’s private implementation. Document one complete workflow for new contributors.

### Desktop framework decision

I recommend Tauri 2 for the prototype. Daymark needs a reliable local database, long-running backups and native file handling. A Rust core can keep these jobs away from typing and rendering while both platforms share one interface. The cost is maintaining two languages and testing [WebView2 on Windows and WebKit on macOS](https://v2.tauri.app/reference/webview-versions/). Measure installation size, memory and latency on both before promising savings.

| Boundary | Shared work | Platform-specific work and checks |
| --- | --- | --- |
| React interface | Topic tree, tabs, editing, board, calendar, drag selection, dialogs and search | Native window controls, keyboard conventions, menus, font sizing and accessibility |
| TypeScript | Reusable pure rules for date selection, recurrence and planning, form state and view models | Keep rules independent of the desktop framework |
| Rust services | Command validation, transactions, migrations, undo, merge, sync and backup | Credential store, notifications, file associations, clipboard formats, sleep and resume |
| Distribution | One release version, compatibility tests and update policy | Build, sign and test each supported OS and CPU. Provide a Windows [offline installer](https://v2.tauri.app/distribute/windows-installer/) with the WebView2 installer included, accepting a larger download. |

Define each command and result once, generate typed bindings and test them against the real worker. Keep each business rule in one language. Move any rule required during background processing into the core and call it from the UI through a command. Persist drafts before releasing inactive editors. Create a native window only when the user detaches a tab or requests another window.

**Decision after the prototype.** Run the same meeting, paste, calendar drag, undo and recovery tests on both operating systems. If a WebView difference blocks reliable editing, accessibility or testing, compare [Electron’s bundled Chromium runtime](https://www.electronjs.org/docs/latest/) on the failing workflow before scaling development. Pick one shell. Keep database and service tests independent of that choice.

### Performance targets

Treat these as engineering targets to validate during the prototype. Use packaged builds on representative Windows and Mac hardware. Record device specifications, OS, build, dataset, network conditions and the median and 95th percentile of each measurement. Assess the targets at the 95th percentile on each platform.

| Operation | Target | Measurement |
| --- | --- | --- |
| Cold startup | < 2 seconds | Launch to an interactive repository picker or restored workspace, without waiting for sync |
| Create a meeting | < 1 second | Confirm creation to a focused, editable first field with the meeting saved locally |
| Switch tabs | < 100 ms | Select an open tab to restored, interactive content |
| Open the calendar | < 300 ms | Request to the visible week with cards ready for interaction |
| Search 10,000 tasks | < 150 ms | Keystroke to visible results with a ready local index |
| Save local changes | < 100 ms | Submit a typical text or task edit to durable local commit, excluding attachment transfer |
| Sync a small change | < 3 seconds | Local commit to visible change on the second connected device via Coolify, with a warm connection and no backlog |

Profile one calendar, ten tabs and two active windows. Measure total memory, idle CPU, typing responsiveness during attachment sync and resource use after closing extra windows. Establish a memory budget from the first measurements. Report initial indexing, offline catch-up and WebDAV snapshot transfers separately. Retest regressions before release.

### The portable file

| Contents | Identity and constraints |
| --- | --- |
| Repository, topics, saved views | Repository UUID, ordered topic IDs, colors, archive state and saved filters. |
| Meetings, agenda points, answers, notes, decisions, templates | Stable IDs, ordering and carryover references. Preserve the template wording and guidance used at insertion. |
| Tasks, planned dates, recurrence, task links | One nullable deadline, many distinct planned dates, parent and follow-up IDs. Unique series and occurrence key. |
| Links and backlinks | Index both ends of each typed relationship. Distinguish agenda references from the originating action. Address a point or answer by ID, independent of title, filename or position. |
| Resources | Give each resource a stable ID, topic, type and editable title. Store the original URL, internal target ID, text or file reference as appropriate. Store file bytes once per content hash with original filenames and media types. Track links to tasks, meetings and notes separately. |
| Goals, focus history, hours | Store one daily total in minutes per local date. Keep focus sessions separate. |
| Inbox and search | Keep unfiled captures and their original references. Rebuild the local search index from repository content. |
| Recovery and sync | Schema history, item revisions, recycle bin entries, activity groups, deletion records, change IDs, pending changes and conflict history. |

One portable file includes all user content, even when opened offline on a clean computer. Keep provider credentials in the operating system’s credential store. Backup locations, connection settings, window layout, reminder delivery state and disposable caches stay on that device. Exclude credentials from repositories, backups and exports. A copy can reconnect to the same repository or become an independent copy with a new repository ID. Require an explicit choice when identity is ambiguous.

SQLite can create [temporary journals](https://www.sqlite.org/tempfiles.html) during use. Use [SQLite’s backup API](https://www.sqlite.org/backup.html) for a consistent, self-contained file while open. Never put the live database on a mounted WebDAV drive or let an external sync client replace it. Validate identity, schema, integrity, references and attachment hashes before restore. Use ordered, immutable migrations with a verified pre-upgrade backup.

**Open, restore or fork.** Open a restored snapshot in a disconnected preview by default. Preserve its pending edits for comparison, with delivery disabled. **Save as independent repository** assigns a fresh repository ID, remaps internal links, and clears inherited delivery queues, remote settings and device registrations. **Reconnect to original** first compares the snapshot, current device and remote revisions. Review differences and publish accepted changes as new actions. Never replay a restored queue automatically.

**Compatibility.** Record the schema version and minimum reader and writer versions. Check them before modifying a file. If writing is unsupported, open read-only when safe or leave the file untouched and explain which update is needed. A failed upgrade must leave a verified recovery path. Preserve newer edits separately before restoring an earlier format.

### Data protection and recovery

| Need | Behavior and acceptance check |
| --- | --- |
| Automatic versioned backups | Keep timestamped snapshots on a configurable schedule. Verify each new copy before rotating older copies. Pin manual and pre-fixture recovery points until explicitly removed. Always create and verify a recovery point before a database migration. A failed backup stops the migration. |
| Recycle bin | Allow configurable retention and show the permanent deletion date. Restore one meeting with its replies and references while leaving unrelated tasks alone. Retain deletion markers for offline devices and protect files still referenced elsewhere. |
| Item revision history | Preview and compare earlier versions of a task, note or meeting. Restore a selected version as a new checked edit and keep the intervening history. |
| Point-in-time recovery | Recreate a chosen point from a verified snapshot and retained changes in a separate file. Show the available time range and any gaps. Review differences and protect current changes before replacing anything. |
| Repository integrity checker | Check schema version, database integrity, references, duplicate occurrences and attachment hashes. Provide a read-only report, with any repair performed on a verified copy. |

Offer optional **repository encryption** for the local file and its backups, and **end-to-end encrypted sync** for sensitive repositories. Decide on a reviewed encryption library, key storage, recovery and device pairing during the first milestone. Explain which metadata the server sees and what happens if all recovery material is lost. For encrypted sync, clients encrypt content and attachments before upload, decrypt on authorized devices and resolve content conflicts locally. Keep plaintext out of server logs and diagnostic reports.

Verify recovery on a clean second computer with the recovery material. Check a wrong key, a lost device, interrupted key changes and restore of an encrypted backup. Keep the last working copy intact on failure. Require explicit confirmation before producing a readable export from an encrypted repository.

### Backup destinations

Open **File → Backups** for the current repository. Show **Back up now**, **Add destination**, **Restore…** and a history of available versions. Display each destination’s location, last verified backup, next scheduled run, pending transfers and latest error. A successful local backup remains visible when a remote upload fails.

| Destination | Setup and behavior |
| --- | --- |
| Local folder | Start with a device-local backup folder outside the live repository. Allow another folder or a removable drive. Show **Open backup folder**. No account or internet access is required. |
| WebDAV | Enter the HTTPS server URL, backup folder and provider credentials if required. Offer **Test connection**. Store each version as a new file, separate from any two-way sync URL. |
| Google Drive | Select **Connect Google Drive**. Use Google’s [desktop OAuth flow](https://developers.google.com/identity/protocols/oauth2/native-app) with the system browser and PKCE. Request the limited [drive.file scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) for files Daymark creates or the user explicitly selects. Create a visible backup folder, display the connected account and use [resumable uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads) for large snapshots. |

1. **Schedule.** Default to a daily local backup when the repository has changed. Allow manual backups, configurable intervals and retention per destination. Run missed jobs when the app next opens the repository and can access it. Show the next run and explain when the app must be running.
2. **Protect.** Back up a consistent, verified `.daymark` snapshot, including embedded resources. Preserve repository encryption. Offer independent backup encryption for an unencrypted repository. Explain key recovery and show the destination, account, size and encryption status before enabling the first upload.
3. **Verify.** Give versions unique IDs so two devices cannot overwrite each other’s backups. Confirm the stored bytes against the snapshot before marking a destination successful or pruning its older automatic versions. Keep pinned restore points. Never prune another device’s versions or unrelated files.
4. **Recover from interruptions.** If a drive is unplugged, storage is full, a connection drops or authorization expires, keep the last verified version and report the affected destination. Retry transient failures without duplicating versions. Stop retries on disconnect. Keep other destinations and local editing available.
5. **Restore.** Offer **Choose local file** before any sign-in, even on a fresh install. Alternatively, connect to a chosen provider and download a version. Verify identity, integrity and resources before opening a separate local copy with uploads and sync off. Ask for the recovery key only if encrypted. Show differences and create a fresh safety backup before any confirmed replacement. Reconnect services only by explicit choice.

Google Drive is a backup destination in this release. A user can run Daymark locally, keep a second copy on an external drive and schedule Drive backups without enabling two-way sync. A device-local copy alone cannot cover loss of the device.

## 4. Sync while both computers are editing

**Optional hosted sync.** For simultaneous editing, Coolify hosts the service. Each computer owns its local database. A task move sends only its changed fields. A new screenshot is transferred once per device and reused by its hash. A server outage leaves local editing and independent backups available.

**Sign-in for hosted sync.** Use a configurable OpenID Connect provider such as [authentik](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/) with [system-browser authorization and PKCE](https://www.rfc-editor.org/rfc/rfc8252.html). Validate access tokens at the API and check device and repository permissions on each request. Signing out stops transfers on that device and keeps unsent work local. A revoked device cannot fetch further updates. Revocation cannot erase a copy already downloaded.

**Database choice.** SQLite handles everyday desktop reads and writes, including search and calendar edits. PostgreSQL is the proposed store for the optional hosted sync service. Its [foreign keys and unique constraints](https://www.postgresql.org/docs/current/ddl-constraints.html) can tie device registrations and changes to a repository and enforce one accepted copy of each change ID within it. These rules apply to sync metadata even when the content is encrypted. The choice is based on the data model. For one person and two devices, expect little perceptible difference in everyday use between server databases.

~~~text
Windows tabs ─ local worker ─ Maple.daymark   ↔    Sync API    ↔    Maple.daymark ─ local worker ─ Mac tabs
                                                    │
                                             Private PostgreSQL
~~~

1. Save each user action locally and notify other windows immediately. Only when sync is enabled, queue its outgoing change in the same SQLite transaction. Give it a unique ID, affected record IDs and the versions read by the editor. Keep input drafts intact. When enabling sync for the first time, confirm the repository and remote destination before establishing a shared baseline.
2. On Coolify, authenticate the device and authorize the repository. Accept each change ID once and order accepted changes per repository in a transaction. Store attachments by hash, initially in PostgreSQL for simpler recovery. Verify bytes before publishing references.
3. Pull changes after the last confirmed position. Apply a complete action and advance the position together. Retry interrupted transfers safely. New devices start from a verified checkpoint. After long offline periods, reconcile pending local work before replacing any local baseline.
4. Use the same merge rules for hosted and WebDAV sync. An unresolved conflict preserves both choices. Keep unrelated work moving. Undo creates a new checked change and cannot silently reverse a newer edit from another device.

Version the sync protocol separately from the file schema. Include the repository ID and a shared history identifier in the handshake. After a server rollback, destination change or incompatible update, stop automatic transfers on a mismatch. Preserve local changes, compare against a verified checkpoint and require review before connecting to the new history. On reconnect, summarize changes from the other computer with links to affected tasks and meetings.

| Simultaneous changes | Expected result |
| --- | --- |
| New meeting reply on Windows, task moved on Mac | Keep both. Planning never changes the deadline. |
| Two new replies to the same point | Keep both IDs and show them in consistent order. |
| Reply arrives while an unanswered point is postponed | Keep the reply on its source. Flag the carryover for review. Never add it to another meeting without approval. |
| Two writers in one paragraph | Trial [Yjs document updates](https://docs.yjs.dev/api/document-updates) for text only. Verify convergence after reconnect and retain revision history. If the editor trial fails, preserve both drafts for comparison. |
| Two different deadlines, two moves of one planned occurrence, or two totals for one day | Show both values with their context. Ask which to keep. Never add two daily totals together. |
| Delete versus edit, or end series versus advance | Hold the conflicting action for review. Keep recoverable content and validate dependencies before committing. |
| Both devices finish the same occurrence | Use the series and original occurrence key to prevent duplicate successors. |

**Operations.** Deploy the API from a [Coolify Compose definition](https://coolify.io/docs/applications/builds/docker-compose) and use a [private PostgreSQL resource](https://coolify.io/docs/databases/postgresql). Keep only the HTTPS service externally accessible. Pair devices explicitly, issue revocable credentials and keep them in the OS credential store. Exclude note content and tokens from logs. Use fictional data in the pilot. Confirm the hosting location is permitted for work content and verify the selected encryption and recovery settings before uploading real material.

**Recovery.** Set up [scheduled database backups](https://coolify.io/docs/databases/backups) off the server. Separately export dated, verified `.daymark` snapshots for direct opening in the app. Restore both into an isolated environment, verify attachments and simulate loss of one computer. Never treat a server database dump as a portable repository.

### Sync center

Keep local save confirmation separate from remote delivery. Show **Saved locally** for repositories without sync. For connected repositories, expose a text label and icon in every window. Selecting it opens the sync center for that repository.

| Status | Meaning and action |
| --- | --- |
| Synced | All local changes acknowledged, no known conflicts or pending downloads. Show the last confirmed sync time. |
| Synchronizing | Show pending uploads and downloads, progress and pending item counts. |
| Offline | Show the number of local changes waiting for connection. Retry automatically on reconnect. |
| Attention required | Compare both versions, resolve a conflict or defer it without blocking unrelated work. |
| Error | Explain the failed operation, preserve pending work and offer retry or a settings shortcut. |

List connected devices and last contact when available, pending changes, conflicts, last successful sync and **Sync now**. For WebDAV, label device information that the provider cannot supply as unavailable. Verify that pending work survives restarting offline and that a rejected upload never shows as synced.

### Standard WebDAV support

Each repository can have **zero or one active two-way sync method** and multiple independent backup destinations. In WebDAV sync mode, the application exchanges one complete repository snapshot at a configured URL. Switching modes requires a verified local copy and reconciliation of pending changes.

- Test the provider with a disposable file. Verify strong version tags, conditional creation and rejection of stale writes. Use [HTTP conditional requests](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1) and account for [WebDAV validator behavior](https://www.rfc-editor.org/rfc/rfc4918.html#section-8.6).
- Create using `If-None-Match: *`. For updates use `If-Match` with the last observed strong ETag. If another device wins, download into staging, verify it, compare against the common base, merge records and retry with the new tag. Confirm the uploaded revision before acknowledging it. Never overwrite changes made while an upload was in progress.
- If the remote file disappears, has an unexpected identity, lacks a safe common baseline or fails validation, retain the last good local copy and ask for review. For servers that ignore conditional writes, allow separate dated backups only.
- Batch transfers after edits settle and provide **Sync now**. Measure bandwidth and latency at 10, 100 and 500 MB. A one-field edit to a 100 MB repository can require a 100 MB upload in this mode. This is the main reason to prefer Coolify for concurrent use.

## 5. What must carry over from Daymark

| Workflow | Acceptance criteria |
| --- | --- |
| Meeting notes | Meet the [one-second creation target](#performance-targets). Capture attendees, grouped questions and replies, unanswered points, wrapping text, general notes and decisions. Keep keyboard navigation and autosaved drafts. |
| Suggestions and carryover | Offer topic-specific open tasks and categorized templates only when adding a point. Keep source labels and colors, an independent template editor and descriptions. Offer an optional meeting wrap-up showing decisions, actions and unanswered points. Postpone one or all unanswered points. Require explicit selection for the destination, offer to create a meeting and support rescheduling an entire meeting. |
| Action items | Create linked tasks and subtasks from a meeting. Preserve separate dated Agenda and Action item links in both directions. Removing an agenda reference keeps the original task. |
| Task planning | Topic and combined boards, Today, Week, Month, Review and Goals. Preserve German dates, independent deadlines and multiple planned days, workday filter, vertical month zoom, full descriptions, deadline tint, workload, unscheduled panel and inline status changes. |
| Task actions | Box-select, drag across weeks, shift to next workday and undo the batch with Ctrl+Z or ⌘Z. Preserve priority, follow-ups, child visibility, dependency prompts, recurring schedules, occurrence versus series choices and Not relevant as a closed state. |
| Resources | On Windows and Mac, paste each supported type, sync, reopen offline and copy it back. Verify exact URLs, table cells and whitespace. Confirm that one hyperlink with HTML and plain text creates one bookmark and that pasting into a reply creates no separate resource. |
| Reporting | Keep focus launch on the calendar, one daily hours entry and optional evening or next-morning reminders. Choose which computer sends reminders to avoid duplicates. |

### Activity history

Record each meaningful change with its action ID, timestamp, originating device, affected items and previous and new revisions. Group a batch drag, a recurring completion with its successor and a meeting action with its links as single actions. Combine continuous typing into revision checkpoints. Store the activity with the underlying change so retries cannot produce duplicate entries.

Provide a repository timeline and a history panel on each item. Filter by topic, date, item, device or action. Show creation, deadline and status changes, agenda links, subtask completion, follow-ups, conflict resolutions, deletions and restores. Open the affected item, compare revisions or undo an eligible action. Warn when a later edit would be affected. A restore adds a visible entry and keeps the previous versions.

**Review and customization.** Add saved reports for overdue and completed tasks by topic, unanswered agenda points and follow-ups. Let users select date ranges, visible columns, grouping, sorting and card density. Keep manual working hours at one total per date and show focus time separately. Verify that a saved report reproduces the same results after restart and that a cross-topic reference does not double-count a task.

## 6. Reviewed migration from Obsidian

1. Read a copy of the vault. Detect the active task store from Daymark's configuration. Import SQLite tasks when active or parse Markdown tasks otherwise. Do not duplicate tasks by reading archived copies as additional sources.
2. Map selected module folders to topics. Read board definitions, meeting text, replies, carryovers and freeform notes from Markdown, the editable catalogue from `Daymark/Module Tasklist.md` and attachments from their referenced paths, including each module’s resources folder. Read supported settings, goals, focus history and daily hours from the plugin’s `data.json`. Preserve meeting UUIDs and task links from the active registry. Use the source path and block ID together for legacy references. Retain the source-to-ID mapping for the final import.
3. Preview counts by topic. Surface duplicate identities, missing files, unrecognized note content, ambiguous title matches and unresolved links. Preserve originals for later recovery. Allow cancellation and defer unclear mappings to review.
4. After approval, create a **new** file. Reopen offline and reconcile counts, task hierarchy, dates, links, daily totals and attachment hashes. Provide Markdown, JSON and attachment export. Leave all source notes, the plugin and its database untouched.
5. Keep the approved import as a baseline for the pilot. At cutover, pause both copies, back them up and compare their changes against that baseline. Stage a fresh import and show pilot-only edits, conflicting changes, deletions and unmatched items. Reconcile explicitly before switching to one working repository. Keep both originals available for recovery.

### Portable exports

Use **File → Export** to choose an item, topic or entire repository. Show the scope, formats, destination and estimated size. Keep export separate from restoring an exact backup.

| Selection | Formats and acceptance criteria |
| --- | --- |
| Meetings and notes | Markdown and PDF with headings, attendees, agenda points, answers, decisions, action items and readable links where applicable. |
| Tasks | CSV for spreadsheets and JSON for structured data. Preserve IDs, topic, status, deadlines, planned days, parent and follow-up relationships, recurrence and meeting references. |
| Working hours | Excel workbook (.xlsx) with one row per reported date and a numeric duration. Preserve explicit zero-hour days and keep unreported dates distinct. |
| Resources | Export files and images in their original formats, plus bookmarks, snippets and tables in readable formats. Resolve filename collisions without losing files. |
| Entire repository | A browsable folder tree by topic with a linked index, inbox, templates, goals, focus and hours records, task data, original resources and a manifest mapping IDs to files. |

Export one consistent revision. Open the result without Daymark, check counts, Unicode filenames, links, multiple planned dates, attachment hashes and spreadsheet durations. Flag references outside the chosen scope. Exclude credentials and device settings. Report any omissions and leave a previous export intact if the new one fails.

## 7. Empty by default, with optional developer fixtures

- Ship an on-demand generator in the desktop app. Keep prebuilt sample repositories, test fixtures, example catalogues and demo assets out of installers, updates and server images.
- Never populate a repository automatically with sample topics, meetings, tasks, templates, notes, resources, goals or time entries. Keep the template editor and Resources available with empty lists. Preserve content that users create, import or sync.

### Discover and preview

In **Help → About Daymark**, activate the version label seven times by click or keyboard to reveal **Developer** for this session. Keep developer commands out of ordinary menus and search until revealed. Revealing the menu changes no data.

With a repository open, choose **Developer → Populate with fixture data…**. Generate a new random seed for each preview. Use it to invent names, text, relationships and dates around the current week. Retain the seed and reference date for exact replay. Include linked meetings, answers and pending points, tasks with subtasks and recurrence, calendar plans, templates and resources. No input may come from an Obsidian vault, a real repository or the clipboard, even in anonymized form. Avoid sending reminders or starting timers.

Show the repository name and path, item counts by type, sync status, backup locations and rollback options before writing anything. Default to **Try in a local copy**. This creates a separate repository with a new ID and no sync connection or inherited remote backups. Offer **Add to current repository** as a deliberate alternative. Warn when fixtures will be included in scheduled remote backups or reach other devices through sync, including after reconnecting.

> **Add fictional data to this repository?**
>
> Daymark will create a local backup first. The generated items will appear alongside your own work. They may also appear in scheduled backups and on synced devices. You can remove this batch later. Restoring the full backup will also roll back changes made after it.

Use the warning above for the current repository. For a local copy, explain that the original stays unchanged and the copy stays offline. Focus **Cancel** by default. Escape cancels. Leave **I understand what will change** unchecked. Enable **Back up and populate** only after the user checks it. Recheck the target and sync state at confirmation. If either changed, show the updated preview and reset the checkbox.

### Backup and rollback

1. Flush pending edits across the repository’s windows. Serialize the operation with local writes and incoming sync. Create a uniquely named, timestamped SQLite snapshot in the device’s backup directory outside the synced repository. Reopen it and verify its identity, integrity, relationships and embedded files. If saving or verification fails, stop before adding any fixtures.
2. Append the previewed items in one transaction using fresh IDs. Record a batch ID, original item versions and a durable link to the verified local backup. Keep the backup path device-local. Roll back the entire transaction on failure. Prevent double-clicks or retries from adding the same batch twice.
3. Show **Fixture data added** with **Roll back** and **Show backup**. Keep recovery accessible from **File → Backups** after restart, even when Developer is hidden. Retain the restore point until explicitly removed.
4. For a trial copy, **Roll back** returns to the original and offers to keep or discard the copy. Warn about any edits in the copy before discarding it. For the current repository, default to **Remove fixture batch**. Remove only unchanged generated items. Review edited items, new references and dependent records before removal. Preserve unrelated work and shared resources. Sync the approved removals as ordinary changes.
5. Offer **Restore full backup** for exact recovery. Show the snapshot date and changes since then, verify the backup again and save the current state before replacement. Default to opening a recovered copy. Require explicit confirmation for replacement. Reconcile synced repositories through the active sync method before publishing any rollback so another computer’s newer work cannot be silently overwritten.

### Developer tools

Keep the following tools behind the same session-only Developer menu. Leave **File → Backups** and the ordinary integrity checker available without enabling developer mode.

| Tool | Purpose and limits |
| --- | --- |
| Fixture generator and rollback | Use the preview, warning, verified backup and rollback flow above. Include a large dataset preset with 10,000 tasks and configurable resource sizes for repeatable performance runs. |
| Simulate offline mode | Pause network delivery in a disposable repository. Show a persistent simulation label, queue edits locally and verify reconnect behavior. |
| Simulate conflicts | Generate competing deadlines, meeting edits and delete-versus-edit cases against an isolated test peer. Never publish simulated changes to a live repository. |
| Database inspector | Browse schema, indexes, counts and selected records through a read-only connection to the unlocked repository. Disable writes and arbitrary SQL execution. |
| Migration history | Show applied versions, dates, validation results and available pre-upgrade backups. |
| Performance monitor | Record startup, memory, CPU, rendering times, search, saves and sync latency against the [performance targets](#performance-targets). |
| Repository diagnostics | Check broken links, duplicate identifiers, missing assets and pending changes. Offer a path to recovery without silently editing data. |
| Export diagnostic report | Preview an allowlisted summary of versions, counts, timings and error codes. Exclude content, filenames, local paths, URLs, credentials, keys and personal identifiers. Save locally only on request. |

### Release checks

- Start each packaged app on a clean computer with networking disabled. Create a repository, capture a meeting, add a linked task and image, back up to a local folder and restore on another offline computer. Verify the link, image and task dates. No account, cached login or network check may be required.
- With sync off, enable local, WebDAV and Google Drive backups together. Interrupt a Drive upload, disconnect a removable drive and expire WebDAV credentials in separate runs. Verify independent status, retry without duplication, retention of the last good version and continued local editing. Restore a backup from each destination.
- Disconnect a provider and confirm that queued uploads stop, existing copies remain available and no other repository inherits its settings. Verify that a downloaded backup opens offline without the provider’s credentials and that an encrypted one still requires its recovery material.
- On packaged Windows and macOS builds with clean profiles, verify empty first launch, empty repositories after reopening and syncing, and upgrades without automatic fixtures.
- Test accidental discovery, cancellation, insufficient disk space, a failed backup check and interruption during population. None may leave partial fixtures or publish them to sync.
- Verify that the trial copy stays local. Test rollback after restart, after an unrelated edit and after a second device edits a fixture. Confirm that shared resources and user work survive. Restore the verified snapshot offline and compare it with the original repository.
- Restart after using developer tools. Check that the menu is hidden again, simulations have stopped, no trial-copy or simulated changes reached a live server and a diagnostic export contains none of the private test strings. Check the explicitly confirmed current-repository sync path against an isolated test server.

## 8. Build order

Allow **5–8 developer weeks for the first usable offline pilot** and **23–37 developer weeks for the expanded release**, including the pilot. These are preliminary estimates for one experienced developer working sequentially, with [testing in each stage](daymark-testing.md#rollout). Stage 4 includes an additional 1–2 weeks for provider integration and backup recovery checks. Allow separate lead time for external reviews, infrastructure access and signing credentials. Re-estimate after measuring the cross-platform build, editor, sync and recovery work in stage 1.

| Stage | Effort | What the user can try or verify |
| --- | --- | --- |
| 1. Offline and two-device prototype | 2–3 weeks | Build both apps and the first automated checks. Run the [first demonstration](#2-first-working-demonstration) locally with synthetic data, then connect a second device. Establish stable links, change IDs, migrations and backup. Trial the editor, encrypted sync and WebDAV conflict handling. Record baseline performance and decide on the framework. |
| 2. First usable pilot | 3–5 weeks | Start offline without an account. Create topics, use All topics, tabs and detached windows. Take meeting notes by keyboard, create linked actions, plan the week and search offline. Try a local fixture copy, view basic sync status, schedule local backups and restore a verified snapshot without signing in. |
| 3. Complete existing workflows | 4–6 weeks | Finish the [Daymark workflows](#5-what-must-carry-over-from-daymark) including templates, carryover, recurrence, dependencies, hours, clipboard resources, grouped undo and item revisions. Replay plugin behavior tests against the new model. |
| 4. Sync, recovery and migration | 6–10 weeks | Finish optional sign-in, the sync center, pairing, both sync modes, WebDAV and Google Drive backups, encryption and key recovery. Verify versioned backups, recycle bin, point-in-time recovery, integrity checking, fixture rollback across devices and reviewed import. Test outages and recovery on both platforms. |
| 5. Productivity tools | 3–5 weeks | Complete inline @ references, backlinks, the command palette, Inbox, global capture, split views, pinned tabs, saved workspaces and keyboard navigation. Navigate an entire meeting and follow-up without the mouse. |
| 6. Review, portability and diagnostics | 3–5 weeks | Deliver activity timelines, advanced reports, customization, every export format and the developer toolkit. Run the large fixture profile, validate diagnostic redaction and review performance against the targets. |
| 7. Release candidate | 2–3 weeks | Pilot through a full workweek. Test the final [signed Windows](https://v2.tauri.app/distribute/sign/windows/) and [signed and notarized macOS](https://v2.tauri.app/distribute/sign/macos/) installers through the [release checklist](daymark-testing.md#release-checklist). |

### Decisions before proceeding

- **After stage 1**, proceed to the offline pilot when both platforms can create, reopen and restore a portable file, preserve drafts after a crash and complete the editor checks. Enable each sync method for pilot use only after both computers converge, conflicts remain recoverable and the editor stays responsive during transfer. Test a stale WebDAV write and a dropped acknowledgement.
- **Before a real-data pilot**, verify local backup and restore, check any selected encryption options and compare a reviewed import with a copy of the source vault. Confirm hosting permission only for remote services that will receive work content. Keep Obsidian available as the fallback. Use fictional fixtures until these checks pass.
- **Before switching over**, restore a backup on a clean device, open a readable export outside Daymark, reconcile item counts and links, and review outstanding sync conflicts. Run the final import only after approval. Keep the original vault intact.

### Later product decisions

After the desktop release has proven reliable, evaluate AI integration, team collaboration, mobile apps and a public plugin system separately. The current estimate covers the single-user desktop release.
