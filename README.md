# Daymark Desktop

Turn a meeting reply into a task, plan the work and keep its deadline separate. Daymark is an early prototype for an offline Windows and macOS app.

**There is no installer yet.** The current browser experiment uses temporary SQLite files and fictional input. Keep real notes out of it.

## Start here

- [Check the local desktop picker](docs/user/choose-a-repository.md)
- [Try the offline workflow](docs/user/plan-an-action.md)
- [Set up a development environment](CONTRIBUTING.md)
- [Follow the work on GitHub Issues](https://github.com/julianhoelz94/daymark-desktop/issues)
- [Read the architecture](docs/technical/architecture.md), [implementation plan](docs/plans/daymark-desktop.md) or [testing plan](docs/plans/daymark-testing.md)

## What works today

The automated scenario saves a meeting, a reply and one linked action. It changes the planned day, snapshots the open database and reopens the copy in a fresh offline browser session. Tests verify the original deadline, reply and identifiers.

The native Tauri build opens a local-only repository picker. Create, open and restore are still unavailable. User-managed repositories, import, the full calendar and two-device sync are planned. The experimental database format can change.
