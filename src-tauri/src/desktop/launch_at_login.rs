// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/LaunchAtLogin.swift (LaunchAtLoginController) and
// whitenoise-linux/app/settings_pages.odin (apply_autostart)
//! Starting the app when the user logs in. The system keeps the choice; it is off until the user turns it on.

use serde::{Deserialize, Serialize};
use specta::Type;

/// What the setting shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LaunchAtLoginState {
    pub enabled: bool,
    /// The last change failed, or the state could not be read.
    pub failed: bool,
}

/// The system did not do it. What failed is not shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Failed;

/// The system's login items, behind a trait so the rules can be tested without changing the computer.
pub trait LaunchAtLoginService {
    fn is_enabled(&self) -> Result<bool, Failed>;
    fn register(&self) -> Result<(), Failed>;
    fn unregister(&self) -> Result<(), Failed>;
}

pub fn state(service: &dyn LaunchAtLoginService) -> LaunchAtLoginState {
    match service.is_enabled() {
        Ok(enabled) => LaunchAtLoginState {
            enabled,
            failed: false,
        },
        Err(Failed) => LaunchAtLoginState {
            enabled: false,
            failed: true,
        },
    }
}

/// Turns it on or off. Nothing is asked of the system when it already is as wanted; a failure leaves what the system
/// says, and says that it failed.
pub fn set_enabled(service: &dyn LaunchAtLoginService, enabled: bool) -> LaunchAtLoginState {
    let current = state(service);
    if !current.failed && current.enabled == enabled {
        return current;
    }
    let changed = if enabled {
        service.register()
    } else {
        service.unregister()
    };
    let after = state(service);
    LaunchAtLoginState {
        failed: after.failed || changed.is_err(),
        ..after
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;

    #[derive(Default)]
    struct Fake {
        enabled: Cell<bool>,
        fails: Cell<bool>,
        calls: RefCell<Vec<&'static str>>,
    }

    impl LaunchAtLoginService for Fake {
        fn is_enabled(&self) -> Result<bool, Failed> {
            Ok(self.enabled.get())
        }
        fn register(&self) -> Result<(), Failed> {
            self.calls.borrow_mut().push("register");
            if self.fails.get() {
                return Err(Failed);
            }
            self.enabled.set(true);
            Ok(())
        }
        fn unregister(&self) -> Result<(), Failed> {
            self.calls.borrow_mut().push("unregister");
            self.enabled.set(false);
            Ok(())
        }
    }

    #[test]
    fn it_is_off_at_first_and_turns_on_and_off() {
        let fake = Fake::default();
        assert_eq!(
            state(&fake),
            LaunchAtLoginState {
                enabled: false,
                failed: false
            }
        );
        assert!(set_enabled(&fake, true).enabled);
        assert!(!set_enabled(&fake, false).enabled);
        assert_eq!(*fake.calls.borrow(), ["register", "unregister"]);
    }

    #[test]
    fn the_system_is_not_asked_for_what_already_is() {
        let fake = Fake::default();
        set_enabled(&fake, false);
        fake.enabled.set(true);
        set_enabled(&fake, true);
        assert!(fake.calls.borrow().is_empty());
    }

    #[test]
    fn a_failure_says_so_and_shows_what_the_system_has() {
        let fake = Fake::default();
        fake.fails.set(true);
        assert_eq!(
            set_enabled(&fake, true),
            LaunchAtLoginState {
                enabled: false,
                failed: true
            }
        );
    }
}
