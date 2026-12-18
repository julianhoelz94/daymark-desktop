//! Navigation policy for the embedded document. No network resolution is needed.

/// Accept only the picker at the platform's virtual Tauri origin.
/// The caller supplies the normalized URL from the web view.
pub fn local_picker(url: &str, windows: bool) -> bool {
    let root = if windows {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    matches!(url.strip_prefix(root), Some("" | "index.html"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The other platform's address may reach a real network endpoint.
    #[test]
    fn restrict_navigation() {
        for (root, windows) in [
            ("http://tauri.localhost/", true),
            ("tauri://localhost/", false),
        ] {
            for path in ["", "index.html"] {
                let url = format!("{root}{path}");
                assert!(local_picker(&url, windows));
                assert!(!local_picker(&url, !windows));
            }
            for path in [
                "admin.html",
                "index.html?target=other",
                "../",
                "index.html#other",
            ] {
                assert!(!local_picker(&format!("{root}{path}"), windows));
            }
        }
    }

    /// Reject lookalike domains, explicit ports and direct local file access.
    #[test]
    fn reject_other_origins() {
        for other in [
            "https://example.invalid",
            "http://tauri.localhost:8000/",
            "tauri://localhost.example.invalid/",
            "file:///index.html",
            "http://tauri.localhost.example.invalid/",
        ] {
            assert!(!local_picker(other, true));
            assert!(!local_picker(other, false));
        }
    }
}
