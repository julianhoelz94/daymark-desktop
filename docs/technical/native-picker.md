# Offline picker verification

The [first desktop build](../../CONTRIBUTING.md#build-the-desktop-picker) exercises one local Tauri window. It cannot change a repository. There is no installer, update service, test server, sign-in or database adapter. This is a feasibility build for [#10](https://github.com/julianhoelz94/daymark-desktop/issues/10).

## What ships in the test build

- [Build script](../../scripts/build.mjs) bundles the small TypeScript entry point with esbuild and copies an explicit set of local assets. The browser experiment and long-language fixture live outside the embedded directory. Keep generated output out of source control.
- [Picker](../../native-ui/picker.ts) uses English text resources for labels, descriptions, status and unavailable actions. Missing keys retain English speech hints. The interface has no dates. Changing locale leaves the DD.MM.YYYY calendar convention alone. The local font covers Latin text and falls back to system fonts for other characters.
- [Host](../../src-tauri/src/main.rs) creates the configured window once and accepts only the virtual Tauri document address for that platform. It rejects popups. The [policy](../../src-tauri/tauri.conf.json) blocks network connections and permits local scripts, images, fonts and styles. No file or service commands are registered. WebView storage is ephemeral. The engine can still create operating system cache files.
- Native failures use embedded English resources so a missing Windows runtime can be explained before rendering HTML. The Windows configuration selects an offline installer for future packaging. Bundling is disabled until installer work starts.

## Repeat the checks

1. Run `npm run check`. The configuration tests reject a remote window, server, asset directory, extra font source and online bootstrapper. Protocol tests use temporary Node processes. The [browser checks](../../tests/e2e/picker.spec.ts) open local files offline, watch requests and sockets through close, check keyboard order, reload twice and check storage. The second fixture deliberately omits one label. Repeat with `DAYMARK_BROWSER=webkit npm run e2e` in Bash. These tests run against the assets outside Tauri.
2. Run the [native workflow](../../.github/workflows/native.yml) on disposable GitHub-hosted Windows and macOS runners. The debug-only smoke build uses a temporary working directory, a Windows WebView profile override and a nonpersistent web view. Its [driver](../../src-tauri/src/smoke.rs) checks the focused picker and bundled font after page load. The last reopen injects the separate long-language fixture, checks the English fallback and sizes text to 200%. It signals readiness on stdout and waits for a quit request on stdin. The [runner](../../scripts/native-smoke.mjs) records the first launch, two reopens, process exit, leftover repository files in the profile, WebView version, OS, CPU, RAM, build ID and binary size. Startup runs from spawn to the signal. Memory is the root process working set or RSS after two idle seconds. It excludes WebView helpers.
3. The workflow builds a separate release executable, checks it for driver markers and requires Cargo to reject a release with the smoke feature. Release artifacts stay on the runner. The timing samples are debug baselines only.

## Remaining clean-machine checks

A hosted runner can already have an installed runtime and network access. Record these observations separately before accepting the milestone.

1. Prepare disposable Windows and macOS images with reviewed binaries, a dedicated smoke build, and local monitoring tools. Record the commit, OS build, architecture, RAM, CPU, web view version and exact binary sizes. Start a process-attributed connection trace before launch. Disable networking and keep it disabled until the final trace stops.
2. On a supported Windows image without WebView2, verify the local remedy, install the matching standalone runtime offline and repeat. On macOS use the system WebKit. Confirm the first action and status remain visible at 200% text, move focus in both directions and check the English fallback. Repeat with the extended labels on each platform.
3. Idle, quit and reopen twice. Check for surviving processes, accounts and repository files. Separate OS background traffic from Daymark and its WebView helpers. Report attempted connections for startup, idle and shutdown, including blocked requests. Expect zero. Include only sanitized counts. Record any missing attribution as unresolved. Revert each test image afterward.

## Tool and asset terms

The Rust toolchain, Tauri and esbuild offer MIT or Apache licenses. The native dialog library uses MIT. LLVM-MinGW uses LLVM with its runtime exceptions and MinGW-w64 components. These tools permit commercial use without license fees. The illustration and application mark are local project artwork. DM Sans Latin variable weight comes from `@fontsource-variable/dm-sans` 5.3.1 under the [SIL Open Font License](../../native-ui/OFL.txt), included with the font. Retain the required notices. WebView2 and Apple system software have separate platform terms. Review redistribution and attribution before producing an installer.
