# Generated folder transfer and cutover

[Source review](../user/migrate.md) and [cutover](../user/migrate-cutover.md) exercise a versioned **synthetic rehearsal format**. The adapters were developed independently from fictional fixtures. Compatibility with a particular plugin release, live database, private vault or arbitrary Markdown is unverified. Keep these tests offline and fictional.

## Format 1

Select a folder containing the following relative paths. All text is UTF-8. Preserve capitalization, separators and block spelling.

| Input                                 | Meaning                                                                                                                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.obsidian/plugins/daymark/data.json` | JSON object. `taskStore` is `markdown` or `sqlite`. Optional boolean `sqliteEnabled` must agree. Missing, malformed, contradictory or unsupported configuration requires a choice.                          |
| `Daymark/{module}/`                   | One topic per observed module folder. Edit proposed topic titles by the opaque destination ID. An empty proposed name explicitly omits a folder. The module key stays fixed.                                |
| `Daymark/Archive/`                    | Archived copies excluded from active work.                                                                                                                                                                  |
| `Daymark/{module}/*.md`               | Markdown records, including nested notes. A loose line `# Board: Name` maps to the topic-filtered Board view. The report retains the original title. No cards are cloned.                                   |
| `Daymark/tasks.sqlite`                | Active SQLite adapter reads the ordinary `tasks` table with text columns `path, block, title, status, due, planned, parent`. Optional fields use SQL NULL. No views, generated columns or journal sidecars. |
| `Daymark/Module Tasklist.md`          | One template per line with title, category, guidance and stable block, for example `- Scope \| Design \| Bring two sketches ^plans`.                                                                        |
| Relative asset references             | One opaque attachment per topic and referenced name. SHA-256 deduplicates identical payloads. References may include the module’s resources folder.                                                         |

The active Markdown adapter recognizes lines like the following. Optional fields follow the title and use literal spaced vertical bars. Supported marks are space, `x` or `X`, `-`, `>` and `?` for `todo`, `completed`, `not_relevant`, `in_progress` and `waiting`. SQLite uses those status strings. A parent is a local block or full relative note path followed by `#^` and its block. Dates are Gregorian ISO calendar days. Neither indentation nor a repeated title binds records.

```text
- [ ] Cover | planned=2028-02-28 | due=2028-02-29 | file=Daymark/Art/resources/sketch.bin ^cover
- [x] Type | parent=cover ^type
```

Generated meetings use a lowercase v4 UUID, an optional date, one title, explicit question and answer lines, prose, decisions and whole-line file references. Questions and replies need local blocks of 1–128 bytes consisting of letters, digits, hyphens or underscores. The following example illustrates the syntax. Generate new IDs for every independent test.

```text
---
id: 54b66a45-b121-4826-a377-84822101acbe
date: 2028-02-29
---
# Art review
? Which cover? ^choice
> Harbour ^answer
Check a print sample.
Decision: Keep the sky.
![[Daymark/Art/resources/sketch.bin]]
```

Optional registry fields in the same JSON object use exact keys. A task key combines the full relative path and block. A point key combines the meeting UUID and block. A task can have one action origin. An agenda link needs a point and no reply. A carryover may additionally name its root. Focus timestamps are closed intervals in Unix seconds. Daily minutes are independent totals from 0 to 1440. Only recycle retention of 1–3650 days transfers as a preference. No upload, reminder or timer is activated.

```json
{
  "taskStore": "markdown",
  "links": [
    {
      "kind": "action",
      "task": "Daymark/Art/Tasks.md#^cover",
      "meeting": "54b66a45-b121-4826-a377-84822101acbe",
      "point": "choice",
      "reply": "answer"
    }
  ],
  "goals": [{ "id": "g", "title": "Prepare proofs", "tasks": ["Daymark/Art/Tasks.md#^cover"] }],
  "focus": [{ "id": "s", "task": "Daymark/Art/Tasks.md#^cover", "started": 100, "stopped": 180 }],
  "hours": [{ "day": "2028-02-29", "minutes": 270 }],
  "preferences": { "retentionDays": 30 }
}
```

## Warnings and omissions

| Review code       | Exact treatment                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `excluded`        | Explicitly omitted a module and its tasks. Re-enter a name to include it.                                                                                                           |
| `archive`         | A file under Archive remains in the source only.                                                                                                                                    |
| `inactive`        | Skipped the inactive database or a stale Markdown task line.                                                                                                                        |
| `unparsed`        | Unsupported content, malformed fields, unreadable note or unsupported preference. Loose content is omitted. Unrecognized inline directives in a valid meeting remain literal prose. |
| `invalidTemplate` | The catalogue line lacks the required fields or block. Skip this line.                                                                                                              |
| `duplicateId`     | A repeated source identity or destination key was skipped after its first registration. Repair and rerun if ambiguous.                                                              |
| `duplicateTopic`  | Two proposed names, including undisputed pilot edits, match after whitespace and case normalization. Rename before approval.                                                        |
| `sameTitle`       | Different task IDs share a title. Both survive.                                                                                                                                     |
| `missingParent`   | Missing or cyclic parent references are omitted. Retain the task independently.                                                                                                     |
| `missingAsset`    | Missing, empty, external, oversized or unsupported reference. No file is fetched.                                                                                                   |
| `unresolved`      | Invalid registry row, unavailable target, orphan reply or unsupported list item. No approximate link is inferred.                                                                   |

References to private files produce `missingAsset`. Daymark checks every component without regard to ASCII case and trims trailing spaces and dots. It excludes dot-prefixed names and names whose stem before the first dot is `config`, `configuration`, `settings`, `credentials`, `secrets`, `database` or `databases`. Reserved extensions include `db`, `db3`, `sqlite`, `sqlite3`, `sql`, `daymark`, `json`, `json5`, `cfg`, `conf`, `ini`, `toml`, `yaml`, `yml`, `env`, `key`, `pem`, `p12` and `pfx`, including hyphenated suffixes such as `sqlite-wal`. SQLite headers and plain Daymark identity headers also block renamed attachments. These checks cover resource links only. The source fingerprint and approved safety copy still include every selected file.

Inspect every warning. To defer, dismiss the review. Repair the generated copy and preview again. Missing active SQLite files, invalid catalogues and unsafe trees block the operation. Inactive file bytes still contribute to the tree fingerprint. The import report, changes, relative keys and backup directory name are local data. Do not copy these into shared evidence.

## Identity and publication

The owner, selected directory and proposal remain bound to one window. The host rejects other properties and path arguments. The walker refuses links and special files. It caps the selection at 8192 entries, depth 16, 1024-byte relative names and 64 MiB total. Assets must fit within 8 MiB each. Configuration is bounded to 2 MiB. Markdown has a 4 MiB limit per note and 100,000 lines in aggregate. SQLite reads a private copy with a fixed projection and a 20,000-task ceiling. Review permits up to 50,000 normalized rows and 20,000 warnings. Use a paused local copy. No portable atomic freeze exists for a folder edited by another process.

SHA-256 covers sorted relative UTF-8 filenames and bytes, each framed by an unsigned big-endian 64-bit length. No absolute host path participates. Empty directories and timestamps have no record meaning. The owner also captures the full pilot inventory token including its committed revision. Changes invalidate approval. Repeated previews produce the same mapping from namespaced SHA-256 keys, shortened to canonical 128-bit IDs with Daymark's version and variant bits. Meeting UUIDs survive directly. Moving a meeting retains its UUID. Moving a task without updating its path and registry produces a separate addition and deletion.

The first approved transaction creates revision 1 in an isolated new repository with new repository and history IDs. Its immutable generatedImport version 1 receipt holds all portable baseline fields, hashes, mapping, approved omissions and outcomes. Binary content stays in the blob store. Ordinary backups preserve the receipt. Independent copies deliberately clear receipts. Use the original pilot to compare later. The candidate is closed, validated and reopened through a read-only owner. Every supported key and field, including occurrence plan sets, hierarchy, dates, status, guidance, hours, references and attachment hashes, must match. Native integrity checks also hash stored bytes. Publication uses a no-overwrite hard link in the destination filesystem. A failed operation never replaces either input. Retry with a fresh review after failure.

## Three-way comparison

Only an initial import receipt with an explicit `report.compare` value of `false` authorizes comparison. A reconciled file records the merged result and keeps **Last import report** available. Treating the merged result as a new baseline would misclassify the unchanged source title as a fresh edit after a pilot-only rename. The host rejects that comparison before reading the selected folder. Retry from the original pilot.

Compare the immutable baseline with both a fresh proposal and committed live pilot records. Field-only edits and additions on one side survive automatically. Equal values coalesce. A changed field on both sides, unmatched competing additions under one ID or one-sided deletion requires a choice. A child present at baseline, removed in the source and renamed in the pilot yields a deletion conflict on its task. Choosing Pilot retains the renamed child. Keep its occurrence and parent edge as well. Inconsistent links prevent publication. A moved task with no matching source identity remains explicitly reviewable without guessing from its title. Pilot-only records keep their own IDs and attached bytes.

The review checks undisputed topic names together, including archived topics. A pilot rename and a new folder can collide even when both inputs have distinct names. Daymark compares Unicode lowercase names after collapsing whitespace using the same rule as local edits. Disputed names are checked after choosing sides. A collision stops publication and leaves both inputs untouched. Repeat the comparison with distinct folder mappings. Matching titles never merge identities.

At final approval two verified safety copies are prepared in a private sibling directory, a complete regular-file copy of the selected folder and a portable pilot backup. Both inputs are rechecked before publication. Undo history, recycle entries and device-specific reminder state stay in the originals. The third file starts with its own first revision and no transfer consent. Only explicit opening selects it. If interrupted, retain both originals, ignore private staging files and repeat from a fresh preview.

## Verification

Run the focused Rust integration target `migrate`, renderer tests in `tests/migrate.test.ts` and the bundled offline workflow in `tests/workflow/migrate.spec.ts`. Synthetic tests create independent randomized folders, compare a separate source digest, exercise both adapters and verify exact links after reopening. Share only synthetic seeds, counts and outcomes.
