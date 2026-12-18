# Offline search

[Search](../user/search.md) derives an in-memory index from one committed workspace snapshot. It writes no files, commands, query history or record IDs. Each editor and read-only preview has separate state. Reopening a repository starts from its saved records, even after an interrupted build.

## Rebuilds and isolation

A new snapshot after a save, refresh, archive, deletion or restore replaces the index. The host excludes deleted tasks. Archived topics are opt-in. The [index](../../native-ui/search-index.ts) processes up to 512 rows per turn, yielding between batches so editing stays available. A failed build never publishes partial matches. **Rebuild search index** starts over from the current snapshot.

[The panel](../../native-ui/search.ts) discards superseded builds. Completion uses the current query and the owning panel's elements, including when a backup preview detaches the original document. Matching trims the query, normalizes Unicode to NFC, lowercases, folds German sharp s to ss and treats punctuation literally. The index sorts by stable ID once. Each keystroke groups matches in one pass, placing exact matches ahead of prefixes and other substrings. Buttons open the matching ID and focus the corresponding field.

While the query field contains text, [the search styles](../../native-ui/search.css) replace the original navigation lists and topic controls with results. The new meeting and task shortcuts remain available. Clearing the query reveals the same controls and drafts. Confining layout and painting to the results panel reduces redraws on long lists. The [keyboard workflow](../../tests/workflow/search.spec.ts) checks Escape and recovery of the original navigation.

## Timing

Run `npm run test:workflow` with `DAYMARK_WORKFLOW_SEED=search-grid`. Repeat with `DAYMARK_BROWSER=webkit`. Each run checks IDs and reports whether p95 met the target. For a strict timing check, set `DAYMARK_CHECK_SEARCH_TARGET=1` on an otherwise idle machine. Concurrent jobs can delay browser paints on shared runners.

The [timing case](../../tests/workflow/search-timing.spec.ts) supplies a synthetic snapshot with 10,000 seeded tasks across 100 topics, repeated titles and one reply-only word. It reports initial indexing separately from snapshot delivery, from the panel entering the building state to readiness.

Each of 40 samples starts on the last keydown. Ten searches use one broad letter. Thirty complete distinct task titles. After the list changes, two animation frames allow a paint interval before checking the first visible result's expected ID. The 38th sorted sample is p95, with a target below 150 ms. The [restart case](../../tests/workflow/search.spec.ts) exercises two independent SQLite repositories, an edited reply and an abrupt process restart through the offline test pipe. Neither case measures a native WebView.
