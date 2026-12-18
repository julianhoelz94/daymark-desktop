# Topic identity and visibility

A repository starts with no topics. The [topic controls](../../native-ui/topics.ts) let a user create a flat list, filter saved work and archive or restore a topic. See the [user guide](../user/topics.md) for a cross-topic example.

## Ownership

The [record writer](../../native-core/src/meetings/records.rs) assigns a fresh UUIDv4 to each topic. New topics cycle through blue, red, green, yellow, sky blue, pink and teal. The count includes archived topics. Existing colors, migration defaults and pilot import colors stay unchanged to preserve earlier import comparisons. The [sidebar circle](../../native-ui/sidebar.ts) edits the bound topic by ID without changing the open filter. It shares the [preset controls](../../native-ui/topic-colors.ts) and six-digit custom color format with Topic settings. A meeting or task has exactly one `topic_id`. An `addAction` request resolves the selected reply through its point and meeting, then uses the meeting’s topic for the new task and any attached image. New meetings, independent tasks and actions require an active owner in this repository. A missing or archived destination returns `out_of_scope`.

An [agenda reference](agenda.md) joins a point to an existing task, including one in a different topic. Renaming, recoloring, reordering and archiving update only topic metadata. The task, its links and its history keep their identities. An archive keeps existing work accessible through the topic selector, direct links and [search with archives enabled](search.md).

## Writes and order

Use the [version 1 write envelope](native-meetings.md). Create with `kind: "topic"` and `title`. Update with `kind: "manageTopic"` and exactly one `edit` containing `topicId`, `field` and `value`.

| Field      | Accepted value                            | Effect                                                        |
| ---------- | ----------------------------------------- | ------------------------------------------------------------- |
| `title`    | Nonblank string                           | Trim both ends and check uniqueness against all other topics. |
| `color`    | `#` followed by six hexadecimal digits    | Store an sRGB color.                                          |
| `archived` | Boolean                                   | Hide or restore the topic as a destination for new work.      |
| `position` | Zero-based integer within the entire list | Move to that index, including archived topics in the count.   |

[Name comparison](../../native-core/src/meetings/topics.rs) joins whitespace-separated words with a single space, then applies Unicode lowercase. Spelling and internal spacing survive in the saved title. Archived names remain reserved. A rename excludes its own ID. A collision returns `duplicate_topic` and leaves the input available to correct. Search uses separate normalization rules.

[Schema 3](../../native-core/src/storage/v3.sql) initializes positions from existing row IDs, defaults the color to `#24766C` and leaves topics active. It preserves legacy titles. New topics append after the greatest position. The [snapshot](../../native-core/src/meetings/snapshot.sql) orders both `topics` and `topicIds` by position then row ID. A move reads that order, relocates the selected ID and writes contiguous positions in one transaction. One change advances the revision once. An unchanged value gets a retry receipt without a new revision.

## Combined view

The editor uses `*` locally for **All topics**. It lists meetings and tasks of active owners directly from the snapshot, in pages of 50 per list. It looks up each owner’s name and color by ID. Counting relationships here would duplicate work discussed in several meetings.

New items in this view offer **Save in topic** with the first active owner selected initially. [Drafts](tabs.md) retain the chosen ID. A filter change only affects navigation. If another window archives the owner, restore it before resuming the draft or explicitly choose another available destination.

## Verification

Use generated repositories and a disposable profile.

```sh
cargo test --locked --manifest-path native-core/Cargo.toml --test topics
npx vitest run tests/topics.test.ts tests/tabs.test.ts
npm run test:workflow
```

[Storage tests](../../native-core/tests/topics.rs) cover collisions, stale revisions and intact links after reopening. [Control tests](../../tests/topics.test.ts) exercise destination selection, errors and paging. The [offline rehearsal](../../tests/workflow/pilot.spec.ts) creates two equally named tasks, discusses one across topics, changes the second topic, archives and restores it, then checks the combined list again after a forced stop. Reuse the printed `DAYMARK_WORKFLOW_SEED` to repeat the generated names. Record IDs are fresh.
