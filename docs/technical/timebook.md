# Daily reporting and focus

The calendar date belongs to the installation’s local wall clock. The German picker normalizes DD.MM.YYYY into ISO. Entry accepts H:MM or HH:MM from 0:00 through 24:00. The owner checks Gregorian dates, integers and bounds independently. The unique day key and stable entry UUID identify corrections. A report replaces the reviewed number of minutes. Absence and explicit zero differ. Overlapping edits fail the revision check and require a fresh review.

The desktop host creates a random UUID in its local profile on first writable open and binds it through a temporary SQLite table. No hostname or account identifier is needed. A single reminder preference in the repository designates one installation. Delivery defaults to off. Enabling prompts for system permission. A denial or unavailable API leaves an in-app message. The open workspace checks after mounting and every minute, including after wake. Editing defers delivery. An evening check applies to today from 18:00 until midnight. Morning covers yesterday from 08:00 until noon. The end is exclusive. Missed windows expire. Yesterday is one Gregorian day back even across daylight saving.

Changing reminder settings submits only the preference. The window keeps the selected date and any edited total in memory across the redraw. Reopening Daily hours uses the latest saved total for the status line and restores the unsent text separately. Closing the workspace ends that temporary state.

The owner checks the designated device, preference, unreported day and unique device/date claim in one transaction. Duplicate wakes, backwards clock jumps, concurrent windows and zero-hour reports cannot deliver twice. A crash between claim and display can miss that reminder. No background service runs when the file is closed.

A focus interval refers to one live, eligible occurrence. A partial unique index permits one active interval per device. The owner timestamps start and stop in UTC seconds and bounds a backwards clock adjustment at the start instant. Resume creates another interval. Daily entries never depend on focus durations.
