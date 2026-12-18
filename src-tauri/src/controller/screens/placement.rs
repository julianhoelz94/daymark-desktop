//! Window recovery in physical pixels. No topology or process window labels are persisted.

/// A desktop rectangle may extend left of or above the primary display.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Rect {
    /// Physical left edge.
    pub(crate) x: i32,
    /// Physical top edge.
    pub(crate) y: i32,
    /// Width including window decorations when this is a window.
    pub(crate) width: u32,
    /// Height including the title bar when this is a window.
    pub(crate) height: u32,
}

/// Widen before computing a right edge. A removed display can leave extreme coordinates.
fn overlap(a: i32, width: u32, b: i32, other: u32) -> u64 {
    let end = (i64::from(a) + i64::from(width)).min(i64::from(b) + i64::from(other));
    end.saturating_sub(i64::from(a.max(b))).max(0) as u64
}

impl Rect {
    /// Avoid taking over an ordinary partly visible or straddling window. At least one
    /// monitor must expose a grabbable portion of the title bar.
    fn reachable(self, area: Self) -> bool {
        overlap(self.x, self.width, area.x, area.width) >= 96
            && overlap(self.y, self.height.min(32), area.y, area.height) >= 16
    }

    /// Prefer the monitor that still contains most of this window. For a missing display,
    /// use the first usable work area. Never place into the gap between monitors.
    pub(crate) fn recover(self, areas: &[Self]) -> Option<Self> {
        if self.width == 0 || self.height == 0 || areas.iter().any(|area| self.reachable(*area)) {
            return None;
        }
        let area = areas
            .iter()
            .rev()
            .filter(|a| a.width >= 96 && a.height >= 32)
            .max_by_key(|a| {
                overlap(self.x, self.width, a.x, a.width)
                    * overlap(self.y, self.height, a.y, a.height)
            })?;
        let width = self.width.min(area.width);
        let height = self.height.min(area.height);
        Some(Self {
            x: area.x.saturating_add(((area.width - width) / 2) as i32),
            y: area.y.saturating_add(((area.height - height) / 2) as i32),
            width,
            height,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Work areas already exclude the dock, menu bar and taskbar.
    const WORK: Rect = Rect {
        x: 0,
        y: 30,
        width: 1280,
        height: 940,
    };
    /// A secondary screen to the left of the laptop panel.
    const SIDE: Rect = Rect {
        x: -1600,
        y: -240,
        width: 1600,
        height: 1000,
    };
    /// A detached window with its title visible only on the secondary display.
    const WINDOW: Rect = Rect {
        x: -1400,
        y: -160,
        width: 900,
        height: 700,
    };

    /// Disconnecting a display centers an inaccessible window in the surviving work area.
    #[test]
    fn removes_negative_display() {
        assert_eq!(WINDOW.recover(&[WORK, SIDE]), None);
        let repaired = WINDOW.recover(&[WORK]).unwrap();
        assert_eq!(
            repaired,
            Rect {
                x: 190,
                y: 150,
                ..WINDOW
            }
        );
        assert_eq!(repaired.recover(&[WORK]), None);
    }

    /// A clipped title needs attention even if its document remains on the monitor.
    #[test]
    fn hidden_title_prefers_the_screen_still_showing_content() {
        let hidden = Rect {
            x: -800,
            y: -320,
            ..WINDOW
        };
        assert_eq!(
            hidden.recover(&[WORK, SIDE]),
            Some(Rect {
                x: -1250,
                y: -90,
                ..WINDOW
            })
        );
        assert_eq!(
            Rect {
                x: -800,
                y: 0,
                ..WINDOW
            }
            .recover(&[WORK, SIDE]),
            None
        );
    }

    /// Disjoint work areas must never be treated as a single usable bounding rectangle.
    #[test]
    fn inaccessible_gap_and_smaller_work_area() {
        let right = Rect {
            x: 2000,
            y: 30,
            ..WORK
        };
        let gap = Rect {
            x: 1300,
            y: 100,
            width: 640,
            height: 480,
        };
        assert_eq!(
            gap.recover(&[WORK, right]),
            Some(Rect {
                x: 320,
                y: 260,
                ..gap
            })
        );
        let small = Rect {
            x: 24,
            y: 16,
            width: 800,
            height: 580,
        };
        assert_eq!(WINDOW.recover(&[small]), Some(small));
    }

    /// Monitor enumeration can transiently be empty during docking. Wait for a valid result.
    #[test]
    fn tolerate_empty_and_extreme_topology() {
        assert_eq!(WINDOW.recover(&[]), None);
        assert_eq!(WINDOW.recover(&[Rect { width: 0, ..WORK }]), None);
        assert_eq!(
            Rect {
                height: 0,
                ..WINDOW
            }
            .recover(&[WORK]),
            None
        );
        assert_eq!(
            Rect {
                x: i32::MAX,
                y: i32::MIN,
                ..WINDOW
            }
            .recover(&[WORK]),
            WINDOW.recover(&[WORK])
        );
    }
}
