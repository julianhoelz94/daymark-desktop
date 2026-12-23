# Tab and companion lifecycle

The [tab controller](../../native-ui/layout-window.ts) owns one live editor per bound window. A tab ID names an editing position. A record ID names committed content and may appear in multiple positions. The [layout model](../../native-ui/layout.ts) keeps pinned tabs first in the strip independently of the order in which the user visited tabs. A pinned tab hides its close control. The layout actions in the command palette and toolbar use the same controller.

## Open beside the editor

`openBeside(editor, kind, id)` rejects a different binding or a missing target. The [resolver](../../native-ui/layout-target.ts) uses the current snapshot and exact parent IDs, including point, reply and occurrence IDs. The [pane](../../native-ui/layout-pane.ts) renders committed text as plain DOM nodes. Its header selects an existing suspended tab. Swapping checkpoints the active tab before loading the other one. A resource preview resolves metadata only. Opening it explicitly invokes the library for that item. Closing a preview releases a clean resource reference.

The primary modifier plus Shift+P toggles a pin. The primary modifier plus Shift+Backslash toggles the second view. F6 swaps views. Repeat events, composition, open dialogs and busy editors suppress those shortcuts. The pane owns no form in the editor and no copy of an editable document.

## Resume positions

The [host](workspace-layout.md) supplies a validated layout and leases independent draft checkpoints. Selection direction, field and grid scroll, page position and the archive toggle travel with the tab. Search strings do not. The companion scroll offset belongs to its suspended tab. Structural changes schedule a write after 24 ms. Ordinary cursor changes wait 400 ms. A draft acknowledgement waits for both its checkpoint and the latest arrangement. A final write on normal exit refreshes the device file even after a key change. Host errors during this flush keep the window open.

## Switch saved layouts

The [public commands](../../native-ui/tabs.ts) check the editor binding before opening another tab or applying a saved layout. A named layout contains positions only. The [merger](../../native-ui/layout-store.ts) assigns fresh IDs to tabs outside this window and updates pin, active and secondary references together. A local draft takes precedence over a preset with the same tab ID. Other dirty tabs remain open exactly once. If this would require more than 64 tabs, the current layout stays open.

[Focused tests](../../tests/layout.test.ts) exercise restart after renaming a target, active selection, pinned and secondary views, extra draft checkpoints, shortcut conflicts and separate repositories.
