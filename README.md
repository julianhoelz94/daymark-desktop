# Daymark Desktop

Turn a meeting reply into a task, plan the work and keep its deadline separate. Daymark is an experimental offline desktop app for Windows and macOS.

**Use generated data only.** The format can change. Ordinary files and their local backups are readable. File protection is optional. Remote backups require encryption. Security review and cross-device validation remain pending. There is no installer yet.

## Start here

- [Choose a local repository](docs/user/choose-a-repository.md)
- [Organize topics](docs/user/topics.md) and [write a meeting](docs/user/write-meeting-notes.md)
- [Plan an action from a reply](docs/user/meeting-action.md) and [arrange the week](docs/user/week.md)
- [Move plans together](docs/user/planner.md) and [review meeting links](docs/user/planner-links.md)
- [Choose an agenda template](docs/user/sessionbook-templates.md), [postpone points](docs/user/sessionbook-postpone.md) or [repeat a meeting](docs/user/sessionbook-series.md)
- [Organize related tasks](docs/user/taskflow.md), [repeat a task](docs/user/taskflow-repeat.md) and [compare views](docs/user/views.md)
- [Record daily hours](docs/user/timebook.md) or [attach a resource](docs/user/resources.md)
- [Review a correction](docs/user/timeline-corrections.md), [undo a group](docs/user/timeline-undo.md) or [recover a deleted item](docs/user/timeline-recycle.md)
- [Find commands and shortcuts](docs/user/commands.md) and [link records with @](docs/user/mentions.md)
- [Capture a follow-up](docs/user/inbox.md), [choose a shortcut](docs/user/inbox-shortcut.md) or [upgrade a file](docs/user/upgrade-v5.md)
- [Split a view](docs/user/split-view.md), [save a workspace](docs/user/saved-workspaces.md) or [resume a draft](docs/user/resume.md)
- [Use two views](docs/user/tabs.md) and [find a saved reply](docs/user/search.md)
- [Schedule local backups](docs/user/schedule-backups.md) or [try a fictional copy](docs/user/trial-copy.md)
- [Back up and restore offline](docs/user/restore-offline.md)
- [Protect a file](docs/user/protection.md) and [recover with a separate key](docs/user/protection-recovery.md)
- [Keep encrypted remote copies](docs/user/remote-backups.md) or [recover one](docs/user/remote-recovery.md)
- [Connect WebDAV](docs/user/connect.md), [pair a hosted device](docs/user/hosted.md) or [review conflicts](docs/user/reconcile.md)
- [Check file health](docs/user/health.md), [inspect a migration](docs/user/migrate.md) or [rehearse a cutover](docs/user/migrate-cutover.md)
- [Set up a development environment](CONTRIBUTING.md)
- [Follow the work on GitHub Issues](https://github.com/julianhoelz94/daymark-desktop/issues)
- [Read the architecture](docs/technical/architecture.md), [implementation plan](docs/plans/daymark-desktop.md) or [testing plan](docs/plans/daymark-testing.md)

## What works today

The desktop code creates local SQLite repositories, saves a multiline reply and links a task back to that exact reply. You can move its planned day across a week boundary, reopen the file, review verified backups and restore a separate copy without an account. Replacement requires a matching history, a fresh comparison, confirmation and a verified safety backup.

Meeting text saves automatically. Enter advances through points and replies. You can keep a meeting beside a Monday-first week, search across topics and recover a device-local draft after a restart. Scheduled backup destinations keep independent histories. The [Milestone 2 rehearsal](docs/technical/offline-pilot.md) covers the evidence and remaining pilot checks.

The [Milestone 1 results](docs/technical/milestone-1.md) summarize the portable checks. [Native checks](docs/technical/native-automation.md) are prepared for isolated runners. The [framework decision](docs/technical/pilot-decision.md) lists the evidence still needed. The [two-device experiment](docs/technical/sync-trial.md) uses disposable local services. The [workflow guide](docs/technical/workflow-parity.md) covers schema 4 and its limits. The [transfer and recovery guide](docs/technical/transfer.md) describes the experimental integrations and their testing limits. Live Drive verification is pending.

The separate [browser preview](docs/user/plan-an-action.md) uses temporary data and a narrower workflow. The [command reference](docs/technical/commands.md) explains the versioned operations and safe retries.
