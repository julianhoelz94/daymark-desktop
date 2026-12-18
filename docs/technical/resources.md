# Portable resources

The [paste and copy guide](../user/resources.md) describes the library and its owner-specific paperclips. The renderer reads clipboard content only during an explicit Paste command or a paste event inside the library. Text fields retain normal browser editing. File choices expose only a leaf name, a MIME hint and bytes.

## Representation selection and verification

For one native paste event, use the first applicable row. A multi-file event becomes a single transaction with one logical entry per file. For the Paste button, resolve each system clipboard item independently. A rejected representation aborts the batch. Tests never access a person's system clipboard.

| Priority | Input and stored representation | Round-trip assertion |
| --- | --- | --- |
| 1 | Picker or event files take precedence over alternate text. Use the original filename and exact bytes. An unknown MIME type falls back to application/octet-stream. | Compare the Unicode leaf name, byte length and SHA-256 after export and independent restore. |
| 2 | For the Paste button, prefer the `web application/x-daymark-file` envelope when present. It carries the original bytes as base64, filename and media type. Revalidate each field. | Read the written envelope into a fresh picker and compare original bytes and filename. |
| 3 | Otherwise use a clipboard image in PNG, JPEG, GIF, WebP order. Generate a name only when none is available. The host checks a container signature and keeps encoded bytes opaque. | Compare stored and exported byte hashes. PNG also has a standard image clipboard flavor. A system clipboard can re-encode pixels. |
| 4 | Explicit TSV wins. Otherwise serialize HTML cells as TSV, quoting tabs, line breaks and quotes inside cells. Preserve equivalent plain TSV verbatim, including its byte order mark, line endings and final newline. Tab-separated text also takes precedence over a single unstructured wrapper cell. | Compare the entire copied string, including empty cells, embedded line breaks and trailing separators. Test a flattened plain alternative alongside a three-cell HTML row with an empty middle cell. |
| 5 | One HTML anchor wins over a plain label. Then try a single URI list entry or a standalone HTTP(S) URL. Store its literal destination and a separate title. | Compare URL case, query, escaping and fragment. Check that preview performs no navigation. |
| 6 | Plain UTF-8 text wins over other markup. Preserve whitespace and byte order marks. Tag code from preformatted markup or common code prefixes, tabular data from tabs. Other HTML becomes inert text. | Compare copied strings including indentation, Unicode and CRLF. Assert the live document contains no pasted elements. |

## Storage and safety

- An import accepts 1–16 nonempty items, 8 MiB decoded in total, 1 MiB per textual item, 8192 UTF-8 bytes per URL and 255 characters per filename or title. Both frontend staging and backend validation precede the first insert. Cancellation, failed reads, validation errors and transaction failures create no entries.
- The Rust owner checks the revision, topic and target identities. Content-addressed `resource_blob` rows use SHA-256. Each paste creates independent `resource` and `resource_format` rows. The transaction receipt replaces each payload with its digest. Metadata projections reject more than 10,000 entries or 50,000 active references. Search inside text reads up to 100 text items and 8 MiB on request, without indexing binaries.
- `task_resource`, `meeting_resource` and `note_resource` distinguish owners. Detaching removes a single association. The library retains unattached entries. Undo can remove a logical entry while shared bytes remain available to history. There is no automatic garbage collection. Verified backups include these tables and all blob bytes. Storage inspection recomputes every digest, and recovery compares inventories before accepting a copy.
- A disconnected template supplies text, anchor attributes and table cells. No clipboard nodes enter the live document. The application never fetches a preview or opens files. Opening a bookmark requires a separate action. The service rechecks the ID, digest, representation, explicit HTTP(S) scheme, conservative ASCII DNS authority and valid port. It rejects userinfo, control characters, common credential parameter names and encoded parameter names. No general secret detector can protect arbitrary text or file contents.
- Browser support for custom binary clipboard types varies. Use the explicit native file picker for interoperable byte-exact export. Staging beside the destination and publishing without replacement protects existing files. Opening a read-only backup allows only a metadata review until restore.

## Evidence

Run `cargo test --locked --manifest-path native-core/Cargo.toml --test resources`, `cargo test --locked --manifest-path native-core/Cargo.toml --lib meetings::resources`, and `npx vitest run tests/resources*.test.ts`. The offline workflow in `tests/workflow/resources.spec.ts` runs under `npm run test:workflow` with the real SQLite worker and synthetic clipboard events. It restores an independent backup and compares copied URL, TSV and binary data against the generated originals.

Physical Windows-to-Mac and Mac-to-Windows checks remain pending. In each direction paste generated fixtures, restore the verified backup on the other platform, then copy into a blank text editor and spreadsheet and export binary files. Compare text, cells, filenames and hashes against the source. Repeat with denied permissions, picker cancellation and duplicate files. Check that pasting into a reply adds no library item.
