//! Package the picker and reject instrumented production builds.

/// Stop before embedding any test hooks in a release binary.
fn main() {
    if cfg!(feature = "smoke") && std::env::var("PROFILE").as_deref() != Ok("debug") {
        panic!("Daymark smoke instrumentation requires a debug build");
    }
    tauri_build::build()
}
