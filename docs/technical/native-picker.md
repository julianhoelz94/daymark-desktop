# Offline picker verification

The [desktop build](../../CONTRIBUTING.md#build-the-desktop-picker) starts at an account-free local picker. No repository opens until a user chooses one or requests a second window on the current file.

## What ships

- The [build script](../../scripts/build.mjs) bundles TypeScript and copies local assets. The browser experiment, alternate-language fixture, test pipe and hosted driver stay outside the production asset tree.
- The [picker](../../native-ui/picker.ts) uses English resources, fallback labels and keyboard focus. Calendar dates follow DD.MM.YYYY independently of the interface language.
- The [host](../../src-tauri/src/main.rs) restricts navigation to the platform's virtual Tauri document and denies popups. Its [policy](../../src-tauri/tauri.conf.json) permits local assets and Tauri's IPC scheme and virtual IPC host. The only application command routes to a [window-bound session](ownership.md). Browser storage is ephemeral. Operating system caches can still exist.
- Startup failures use bundled English messages. Native file dialogs select paths, and an additional native prompt guards protected replacement and upgrade. The host shows failed backup destinations locally and keeps raw paths out of driver logs. The Windows configuration selects an offline runtime installer for future packaging. Bundling remains disabled.

## Repeat the checks

1. Run `npm run check:all` following the [quality guide](native-quality.md). The [browser checks](../../tests/e2e/picker.spec.ts) watch requests and sockets, check keyboard order, reload twice, inspect storage and exercise long labels with a missing translation. The separate Rust-backed workflow tests the actual data services through a pipe.
2. Follow the [native automation guide](native-automation.md) on disposable hosted runners. Record engine, OS, revision and profiling limitations. Check the release build independently.
3. Complete the [framework evidence](pilot-decision.md) with the clean-machine checks below and a verified handoff in both directions.

## Remaining clean-machine checks

A hosted runner can already have an installed runtime and network access. Record these observations separately before accepting the milestone.

1. Prepare disposable Windows and macOS images with reviewed binaries, a dedicated smoke build, and local monitoring tools. Record the commit, OS build, architecture, RAM, CPU, web view version and exact binary sizes. Start a process-attributed connection trace before launch. Disable networking and keep it disabled until the final trace stops.
2. On a supported Windows image without WebView2, verify the local remedy, install the matching standalone runtime offline and repeat. On macOS use the system WebKit. Confirm the first action and status remain visible at 200% text, move focus in both directions and check the English fallback. Repeat with the extended labels on each platform.
3. Idle, quit and reopen twice. Check for surviving processes, accounts and repository files. Separate OS background traffic from Daymark and its WebView helpers. Report attempted connections for startup, idle and shutdown, including blocked requests. Expect zero. Include only sanitized counts. Record any missing attribution as unresolved. Revert each test image afterward.

## Tool and asset terms

The Rust toolchain, Tauri and esbuild offer MIT or Apache licenses. The native dialog library uses MIT. LLVM-MinGW uses LLVM with its runtime exceptions and MinGW-w64 components. These tools permit commercial use without license fees. The illustration and application mark are local project artwork.

The app bundles both typefaces for offline use. DM Sans Latin variable weight comes from `@fontsource-variable/dm-sans` 5.3.1 under the [SIL Open Font License](../../native-ui/OFL.txt). Adobe’s Source Serif 4 Regular, Semibold and Italic are unchanged WOFF2 files from the Rust documentation tool’s static assets. The [font rules](../../native-ui/fonts.css) expose them as `Source Serif`. Keep Adobe’s copyright notice and [SIL Open Font License 1.1](../../native-ui/serif-OFL.txt) with the fonts. The build copies both licenses from `native-ui` alongside the fonts.

WebView2 and Apple system software have separate platform terms. Review redistribution and attribution before producing an installer.
