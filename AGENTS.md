# Contributor instructions

Treat this as a public project. Keep GitHub Issues current, including priority, outcome, verification steps, dependencies and next action. Use one issue and a short-lived `codex/` branch per change. Open draft pull requests by default.

Read [Contributing](CONTRIBUTING.md) and [the technical guide](docs/technical/architecture.md) before changing behavior. Keep the controller, service, entity and storage responsibilities separate. Enforce cognitive complexity of 15 per function and 80 per file, document the code and update user and technical documentation together. User guides must be concise and top-down.

Generate random fixtures from synthetic input only. Never read or reuse personal repositories for fixtures. Do not copy data, notes, identifiers or screenshots from a vault into source control, tests, documentation, public issues or logs.

Run the full local check before pushing, repeat relevant E2E tests, review the exact staged files and inspect GitHub Actions after pushing. Fix failing checks at their source. Keep a reproducible regression test for each fix. Never mark an unexecuted native or remote test as passed.
