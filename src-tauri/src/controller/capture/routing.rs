//! Session-only shortcut policy. Only native window events can supply a destination.

/// The only supported suffixes for the platform's primary modifier plus Shift.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Key {
    /// Default capture chord.
    Space,
    /// Alternative when the default is reserved.
    J,
    /// Alternative when the default is reserved.
    Y,
}

impl Key {
    /// A renderer cannot supply arbitrary accelerators.
    pub(crate) fn parse(value: &str) -> Result<Self, &'static str> {
        match value {
            "space" => Ok(Self::Space),
            "j" => Ok(Self::J),
            "y" => Ok(Self::Y),
            _ => Err("invalid_request"),
        }
    }
}

/// Process-local state. Focus changes and key callbacks never wait for OS registration.
#[derive(Default)]
pub(crate) struct Routing {
    /// Most recently focused live window last. No path or content enters this list.
    windows: Vec<String>,
    /// The one chord actually registered with the OS.
    active: Option<Key>,
    /// Suppress repeats from a held key, even across a focus change.
    down: bool,
}

impl Routing {
    /// Move a window to the front of the focus history or forget a destroyed window.
    pub(crate) fn remember(&mut self, label: &str, live: bool) {
        self.windows.retain(|other| other != label);
        if live {
            self.windows.push(label.into());
        }
    }

    /// Return the confirmed registration so a failed OS call cannot claim a change.
    pub(crate) fn active(&self) -> Option<Key> {
        self.active
    }

    /// The macOS API uses ANSI key positions. A physical Y can be Z (Redo) on QWERTZ.
    /// Keep letter shortcuts in the foreground on Mac and reject stale consent everywhere.
    pub(crate) fn review(
        &self,
        local: Key,
        reviewed: Key,
        enable: bool,
        macos: bool,
    ) -> Result<Option<Key>, &'static str> {
        if self.active.is_some_and(|key| key != reviewed) || (enable && local != reviewed) {
            return Err("capture_changed");
        }
        if enable && macos && reviewed != Key::Space {
            return Err("capture_mac_space");
        }
        Ok(enable.then_some(reviewed))
    }

    /// Update the binding only after successful native registration or removal.
    pub(crate) fn applied(&mut self, next: Option<Key>) {
        self.active = next;
        self.down = false;
    }

    /// Choose a single native destination on the first press, never on repeat or release.
    pub(crate) fn press(&mut self, key: Key, pressed: bool) -> Option<String> {
        if self.active != Some(key) {
            return None;
        }
        let held = std::mem::replace(&mut self.down, pressed);
        if held || !pressed {
            return None;
        }
        self.windows.last().cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::{Key, Routing};

    /// A rejected registration leaves the previous state in place.
    #[test]
    fn explicit_current_consent_only() {
        let mut state = Routing::default();
        assert_eq!(Key::parse("space"), Ok(Key::Space));
        assert_eq!(Key::parse("j"), Ok(Key::J));
        assert_eq!(Key::parse("y"), Ok(Key::Y));
        assert_eq!(Key::parse("Ctrl+Shift+K"), Err("invalid_request"));
        assert_eq!(
            state.review(Key::J, Key::Space, true, false),
            Err("capture_changed")
        );
        assert_eq!(state.active(), None);
        let selected = state.review(Key::J, Key::J, true, false).unwrap();
        assert_eq!(state.active(), None);
        state.applied(selected);
        assert_eq!(
            state.review(Key::Y, Key::Y, true, false),
            Err("capture_changed")
        );
        assert_eq!(state.active(), Some(Key::J));
        state.applied(state.review(Key::J, Key::J, false, false).unwrap());
        assert_eq!(state.active(), None);
    }

    /// Enforce platform scope even for a request sent directly to the native host.
    #[test]
    fn macos_global_capture_only_uses_space() {
        let state = Routing::default();
        for letter in [Key::J, Key::Y] {
            assert_eq!(
                state.review(letter, letter, true, true),
                Err("capture_mac_space")
            );
            assert_eq!(state.review(letter, letter, false, true), Ok(None));
            assert_eq!(state.review(letter, letter, true, false), Ok(Some(letter)));
        }
        assert_eq!(
            state.review(Key::Space, Key::Space, true, true),
            Ok(Some(Key::Space))
        );
    }

    /// Repeats and unrelated events cannot capture into a newly focused repository.
    #[test]
    fn target_last_focused_live_window_once() {
        let mut state = Routing::default();
        state.remember("A", true);
        assert_eq!(state.press(Key::Space, true), None);
        state.applied(Some(Key::Space));
        state.remember("B", true);
        assert_eq!(state.press(Key::Space, true).as_deref(), Some("B"));
        state.remember("A", true);
        assert_eq!(state.press(Key::Y, false), None);
        assert_eq!(state.press(Key::Space, true), None);
        assert_eq!(state.press(Key::Space, false), None);
        assert_eq!(state.press(Key::Space, true).as_deref(), Some("A"));
        state.remember("A", false);
        state.press(Key::Space, false);
        assert_eq!(state.press(Key::Space, true).as_deref(), Some("B"));
        state.remember("B", false);
        state.press(Key::Space, false);
        assert_eq!(state.press(Key::Space, true), None);
    }
}
